/**
 * Cancellation: does `esc` actually reach a command that is already running?
 *
 * `Deadline.expire()` used to only move the clock, which meant probes that had
 * not started yet returned instantly and probes already in flight ran to the
 * timeout they were handed when they spawned. Pressing `esc` on a wedged probe
 * therefore did nothing to that probe — the one case it exists for.
 *
 * These tests use a real subprocess, because the property under test is that a
 * child is KILLED. A fake runner cannot fail this.
 */

import { describe, expect, test } from 'bun:test';
import { Deadline, type RunResult, run } from './exec';
import { runReport } from './index';

describe('Deadline.expire reaches commands already in flight', () => {
  test('a running command is killed, not waited out', async () => {
    const deadline = Deadline.in(30_000);
    const startedAt = Date.now();
    // 30s budget, 5s sleep: nothing but the abort can end this quickly.
    const pending = run(['/bin/sleep', '5'], deadline.clamp(30_000), deadline.signal);
    setTimeout(() => deadline.expire(), 50);

    const result = await pending;
    const elapsedMs = Date.now() - startedAt;

    expect(result.timedOut).toBe(true);
    expect(elapsedMs).toBeLessThan(1_000);
  });

  test('an already-expired deadline does not spawn at all', async () => {
    const deadline = Deadline.in(30_000);
    deadline.expire();
    const result = await run(['/bin/sleep', '5'], 30_000, deadline.signal);
    expect(result.timedOut).toBe(true);
    expect(result.stderr).toBe('cancelled');
  });

  test('without a signal the timeout still bounds the call', async () => {
    // The signal is additive. Losing the ordinary bound would be worse than
    // the bug it fixes, so it is asserted rather than assumed.
    const startedAt = Date.now();
    const result = await run(['/bin/sleep', '5'], 100);
    expect(result.timedOut).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });
});

describe('the signal reaches every command a run issues', () => {
  test('runReport binds the deadline signal to its runner', async () => {
    // The wiring, not the mechanism. `runReport` wraps `run` once so no probe
    // has to remember to pass the signal; if that wrap is ever dropped, esc
    // silently goes back to being a no-op and every other test still passes.
    const signals: (AbortSignal | undefined)[] = [];
    const recordingRun = async (
      argv: readonly string[],
      _timeoutMs: number,
      signal?: AbortSignal,
    ): Promise<RunResult> => {
      signals.push(signal);
      return { argv, code: 1, stdout: '', stderr: '', timedOut: false, durationMs: 1 };
    };

    await runReport({ quick: true, run: recordingRun, deadline: Deadline.in(5_000) });

    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
  });
});
