/**

// CI TIMING NOTE — these budgets are deliberately generous, do not trim them.
//
// `waitForRunCompletion` polls SQLite on an interval, so every test here is a
// real wall-clock race. At the original 5s the round-trip case took 7335ms on a
// loaded CI runner and failed the build (celilo#702), while passing 3/3 locally
// — the worst kind of gate, since it goes red for reasons unrelated to the code
// under test.
//
// @celilo/event-bus already runs its suite with `--timeout 30000` for exactly
// this class of test; this package now matches. Raising the ceiling does not
// weaken the assertions: each test still fails if the event never arrives, only
// not if the machine is briefly busy.

 * Integration tests for the cele2e-wait flow. Designed to fail loud on:
 *   - env-var drift (EVENT_BUS_DB renamed and not propagated to bin/cele2e-wait)
 *   - emit-vs-poll path divergence (cele2e bus-events.ts and the wait
 *     helper write/read different DBs or different type names)
 *   - registry/bin script breakage (the bin doesn't parse args correctly,
 *     or its JSON output schema drifts from waitForRunCompletion's contract)
 *
 * Two layers of testing:
 *   1. Unit: call waitForRunCompletion directly with manual emit. Fast,
 *      no subprocess, exercises the polling logic + bus library.
 *   2. Subprocess: spawn the bin/cele2e-wait script with a fake `cele2e`
 *      stub on PATH that emits the right events to the bus. Exercises
 *      env-var resolution, the bin's arg parsing, JSON output shape,
 *      and exit codes.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineEvents, openBus } from '@celilo/event-bus';
import { emitRunCompleted, emitRunFailed } from '../src/bus-events';
import { waitForRunCompletion } from '../src/wait-for-run';

const NO_SCHEMAS = defineEvents({});

function makeTempDb(): { dir: string; dbPath: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'wait-for-run-'));
  const dbPath = join(dir, 'events.db');
  return {
    dir,
    dbPath,
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    },
  };
}

/**
 * Emit after a delay, with the handle registered so `afterEach` can cancel it.
 *
 * A bare `setTimeout` here is a trap on a loaded machine: if the timer is
 * starved past the end of its own test, it fires after the temp dir has been
 * removed and dies with `SQLiteError: unable to open database file` — reported
 * against whichever test happens to be running at that moment, not the one that
 * scheduled it. That misattribution sent a real investigation looking at an
 * innocent test in a different `describe`.
 */
const pendingEmits: ReturnType<typeof setTimeout>[] = [];
function emitLater(fn: () => void, ms: number): void {
  pendingEmits.push(setTimeout(fn, ms));
}
function clearPendingEmits(): void {
  for (const handle of pendingEmits.splice(0)) clearTimeout(handle);
}

describe('waitForRunCompletion (unit)', () => {
  let dbPath: string;
  let cleanup: () => void;

  beforeEach(() => {
    const t = makeTempDb();
    dbPath = t.dbPath;
    cleanup = t.cleanup;
  });
  afterEach(() => {
    clearPendingEmits();
    cleanup();
  });

  it('returns completed result when e2e.run.completed.<runId> arrives', async () => {
    const runId = 'unit-run-1';
    // Emit the completion event after a short delay; helper polls 100ms.
    emitLater(() => {
      const bus = openBus({ dbPath, events: NO_SCHEMAS });
      try {
        bus.emitRaw(`e2e.run.completed.${runId}`, {
          runId,
          total: 3,
          passed: 3,
          failed: 0,
          durationMs: 12_345,
          resultsDir: '/r/abc',
        });
      } finally {
        bus.close();
      }
    }, 50);

    const result = await waitForRunCompletion({
      runId,
      busPath: dbPath,
      pollIntervalMs: 30,
      timeoutMs: 20_000,
    });

    expect(result.status).toBe('completed');
    if (result.status !== 'completed') throw new Error('unreachable');
    expect(result.passed).toBe(3);
    expect(result.failed).toBe(0);
    expect(result.resultsDir).toBe('/r/abc');
  });

  it('returns failed result when e2e.run.failed.<runId> arrives', async () => {
    const runId = 'unit-run-2';
    emitLater(() => {
      const bus = openBus({ dbPath, events: NO_SCHEMAS });
      try {
        bus.emitRaw(`e2e.run.failed.${runId}`, {
          runId,
          error: 'docker is unavailable',
          durationMs: 200,
        });
      } finally {
        bus.close();
      }
    }, 50);

    const result = await waitForRunCompletion({
      runId,
      busPath: dbPath,
      pollIntervalMs: 30,
      timeoutMs: 20_000,
    });

    expect(result.status).toBe('failed');
    if (result.status !== 'failed') throw new Error('unreachable');
    expect(result.error).toBe('docker is unavailable');
  });

  it('returns timeout result when neither event arrives in time', async () => {
    const result = await waitForRunCompletion({
      runId: 'unit-run-3',
      busPath: dbPath,
      pollIntervalMs: 30,
      timeoutMs: 200,
    });

    expect(result.status).toBe('timeout');
    if (result.status !== 'timeout') throw new Error('unreachable');
    expect(result.durationMs).toBeGreaterThanOrEqual(200);
  });

  it('honors onTimeout override', async () => {
    const result = await waitForRunCompletion({
      runId: 'unit-run-4',
      busPath: dbPath,
      pollIntervalMs: 30,
      timeoutMs: 100,
      onTimeout: () => ({
        status: 'failed',
        runId: 'unit-run-4',
        error: 'orphan',
        durationMs: 0,
      }),
    });
    expect(result.status).toBe('failed');
  });

  it('uses bus library not event-bus CLI — works without the CLI on PATH', async () => {
    // Sentinel: drop a PATH that excludes ~/.bun/bin and verify the
    // helper still resolves events. If we ever shell out to event-bus
    // again, this fails.
    const runId = 'no-cli-on-path';
    emitLater(() => {
      const bus = openBus({ dbPath, events: NO_SCHEMAS });
      try {
        bus.emitRaw(`e2e.run.completed.${runId}`, {
          runId,
          total: 1,
          passed: 1,
          failed: 0,
          durationMs: 1,
          resultsDir: '/x',
        });
      } finally {
        bus.close();
      }
    }, 50);

    const origPath = process.env.PATH;
    process.env.PATH = '/usr/bin:/bin';
    try {
      const result = await waitForRunCompletion({
        runId,
        busPath: dbPath,
        pollIntervalMs: 30,
        timeoutMs: 20_000,
      });
      expect(result.status).toBe('completed');
    } finally {
      process.env.PATH = origPath;
    }
  });
});

describe('cele2e-wait bin (subprocess)', () => {
  let dir: string;
  let dbPath: string;
  let cleanup: () => void;
  const binPath = resolve(import.meta.dir, '..', 'bin', 'cele2e-wait');

  beforeEach(() => {
    const t = makeTempDb();
    dir = t.dir;
    dbPath = t.dbPath;
    cleanup = t.cleanup;
  });
  afterEach(() => cleanup());

  /**
   * Drop a fake cele2e at `<tmp>/bin/cele2e` that emits a run.completed
   * event with the runId inherited from CELE2E_RUN_ID env. Returns the
   * directory path so callers can prepend it to PATH.
   */
  function fakeCele2eDir(opts: {
    completionPayload?: object;
    failurePayload?: object;
    exitCode?: number;
    runDelayMs?: number;
  }): string {
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    // Absolute path, not the bare '@celilo/event-bus' specifier. The stub lives
    // under tmpdir(), so a bare specifier finds no node_modules on the way up
    // and bun falls back to AUTO-INSTALL — it was resolving the published
    // package out of ~/.bun/install/cache, i.e. a registry round-trip on every
    // spawn, and testing npm's copy of the bus rather than this repo's. That
    // round-trip is what made the event arrive late enough to burn the helper's
    // full --timeout-ms under CI load. An absolute path is deterministic and
    // exercises the workspace source the rest of the suite is asserting about.
    const busEntry = resolve(import.meta.dir, '..', '..', 'event-bus', 'src', 'index.ts');
    const stub = `#!/usr/bin/env bun
import { openBus, defineEvents } from ${JSON.stringify(busEntry)};
const runId = process.env.CELE2E_RUN_ID;
const dbPath = process.env.EVENT_BUS_DB;
if (!runId || !dbPath) {
  console.error('fake cele2e: missing env');
  process.exit(2);
}
await new Promise((r) => setTimeout(r, ${opts.runDelayMs ?? 50}));
const bus = openBus({ dbPath, events: defineEvents({}) });
try {
  ${
    opts.failurePayload
      ? `bus.emitRaw(\`e2e.run.failed.\${runId}\`, ${JSON.stringify({ runId: '__RUNID__', ...opts.failurePayload })}.replaceAll ? ${JSON.stringify({ ...opts.failurePayload })} : ${JSON.stringify({ ...opts.failurePayload })});`
      : `bus.emitRaw(\`e2e.run.completed.\${runId}\`, { runId, ${Object.entries(
          opts.completionPayload ?? {
            total: 1,
            passed: 1,
            failed: 0,
            durationMs: 100,
            resultsDir: '/r/x',
          },
        )
          .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
          .join(', ')} });`
  }
} finally {
  bus.close();
}
process.exit(${opts.exitCode ?? 0});
`;
    const stubPath = join(binDir, 'cele2e');
    writeFileSync(stubPath, stub);
    chmodSync(stubPath, 0o755);
    return binDir;
  }

  /**
   * Everything a CI log needs to explain a failure here, as an `expect()`
   * message so it survives bun's "[N lines elided]" collapse of the passing
   * prefix. Two of these were diagnosed by pushing throwaway instrumentation
   * and reading the runner log; that round trip should not be needed again.
   *
   * The helper redirects the `cele2e` child's stdout/stderr to `logPath`, so on
   * failure that file is the stub's own output — the difference between "the
   * stub never ran" and "it ran and the event was late".
   */
  function diagnose(r: ReturnType<typeof spawnSync>, elapsedMs: number): string {
    let stubOutput = '(could not locate the helper log — stdout was not JSON)';
    try {
      const parsed = JSON.parse(String(r.stdout)) as { runId?: string; logPath?: string };
      const p = parsed.logPath ?? join(tmpdir(), 'cele2e-wait', `${parsed.runId}.log`);
      stubOutput = existsSync(p)
        ? readFileSync(p, 'utf-8').trim() || '(log exists but is empty)'
        : `(no log at ${p})`;
    } catch {
      /* stdout wasn't JSON; the raw value is reported below */
    }
    return [
      `helper exited status=${r.status} signal=${r.signal} after ${elapsedMs}ms`,
      `stdout=${JSON.stringify(r.stdout)}`,
      `stderr=${JSON.stringify(r.stderr)}`,
      `cele2e-stub-output=${JSON.stringify(stubOutput)}`,
    ].join(' | ');
  }

  /**
   * 15s, not bun's default 5s — insurance, not the fix. `spawnSync` blocks, so
   * a helper that runs its full `--timeout-ms 5000` blocks the test for 5s, and
   * a 5s test budget then has no room to report what the helper actually said.
   * The reason the helper ever ran that long was the stub's npm auto-install
   * (see fakeCele2eDir); with that gone the event arrives in tens of ms. Keep
   * the helper at 5000 so a genuine hang still fails loudly and fast.
   */
  it('writes structured JSON on stdout for a passing run, exits 0', () => {
    const fakeDir = fakeCele2eDir({
      completionPayload: { total: 5, passed: 5, failed: 0, durationMs: 1000, resultsDir: '/r/p' },
    });
    const t0 = Date.now();
    const r = spawnSync('bun', [binPath, '--poll-ms', '50', '--timeout-ms', '5000', 'sometest'], {
      env: {
        ...process.env,
        EVENT_BUS_DB: dbPath,
        PATH: `${fakeDir}:${process.env.PATH}`,
      },
      encoding: 'utf-8',
    });
    expect(r.status, diagnose(r, Date.now() - t0)).toBe(0);
    const detail = diagnose(r, Date.now() - t0);
    const result = JSON.parse(r.stdout);
    expect(result.status, detail).toBe('completed');
    expect(result.passed, detail).toBe(5);
    expect(result.failed, detail).toBe(0);
    expect(result.logPath, detail).toBeTruthy();
  }, 15_000);

  it('exits 1 when the run completes but tests fail', () => {
    const fakeDir = fakeCele2eDir({
      completionPayload: { total: 5, passed: 2, failed: 3, durationMs: 2000, resultsDir: '/r/f' },
    });
    const t0 = Date.now();
    const r = spawnSync('bun', [binPath, '--poll-ms', '50', '--timeout-ms', '5000', 'sometest'], {
      env: {
        ...process.env,
        EVENT_BUS_DB: dbPath,
        PATH: `${fakeDir}:${process.env.PATH}`,
      },
      encoding: 'utf-8',
    });
    expect(r.status, diagnose(r, Date.now() - t0)).toBe(1);
    const detail = diagnose(r, Date.now() - t0);
    const result = JSON.parse(r.stdout);
    expect(result.status, detail).toBe('completed');
    expect(result.failed, detail).toBe(3);
  }, 15_000);

  it('reports unconfigured (exit 3) when EVENT_BUS_DB is not set and no celilo data dir', () => {
    const r = spawnSync('bun', [binPath, '--poll-ms', '50', '--timeout-ms', '500', 'sometest'], {
      env: {
        // strip both the bus env and any celilo data dir
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([k]) => k !== 'EVENT_BUS_DB' && k !== 'CELILO_DATA_DIR',
          ),
        ),
        // Force a non-existent celilo data dir.
        CELILO_DATA_DIR: join(dir, 'no-such-dir-on-purpose'),
      },
      encoding: 'utf-8',
    });
    expect(r.status).toBe(3);
    const result = JSON.parse(r.stdout);
    expect(result.status, diagnose(r, -1)).toBe('unconfigured');
  }, 15_000);

  it('cele2e bus emits land in the same DB the helper polls', () => {
    // The full env-var contract: the bin sets EVENT_BUS_DB on the child
    // (via inherited env), cele2e's bus-events.ts resolves it the same
    // way, both write/read the same file. If anyone later renames the
    // env var on one side without the other, this test fails.
    const fakeDir = fakeCele2eDir({
      completionPayload: { total: 1, passed: 1, failed: 0, durationMs: 1, resultsDir: '/r/y' },
    });
    const t0 = Date.now();
    const r = spawnSync('bun', [binPath, '--poll-ms', '50', '--timeout-ms', '5000', 'x'], {
      env: { ...process.env, EVENT_BUS_DB: dbPath, PATH: `${fakeDir}:${process.env.PATH}` },
      encoding: 'utf-8',
    });
    expect(r.status, diagnose(r, Date.now() - t0)).toBe(0);

    // Sanity: the same DB now contains the completion event.
    const bus = openBus({ dbPath, events: NO_SCHEMAS });
    try {
      const events = bus.recentEvents({ limit: 5 });
      expect(events.some((e) => e.type.startsWith('e2e.run.completed.'))).toBe(true);
    } finally {
      bus.close();
    }
  }, 15_000);
});

describe('emit ↔ wait round-trip via the package APIs', () => {
  // This is the "fail loud on emit-side / read-side drift" smoke test.
  // It uses cele2e's actual emitRunCompleted helper (the same call cele2e's
  // runner.ts makes) and the actual waitForRunCompletion read path. If
  // either side renames a type name or changes a payload key, this fails.

  let dbPath: string;
  let cleanup: () => void;
  let origPath: string | undefined;

  beforeEach(() => {
    const t = makeTempDb();
    dbPath = t.dbPath;
    cleanup = t.cleanup;
    origPath = process.env.EVENT_BUS_DB;
    process.env.EVENT_BUS_DB = dbPath;
  });
  afterEach(() => {
    if (origPath === undefined) delete process.env.EVENT_BUS_DB;
    else process.env.EVENT_BUS_DB = origPath;
    cleanup();
  });

  it('emitRunCompleted lands where waitForRunCompletion looks', async () => {
    const runId = 'roundtrip-1';
    emitLater(() => {
      emitRunCompleted({
        runId,
        total: 4,
        passed: 4,
        failed: 0,
        durationMs: 999,
        resultsDir: '/r/z',
      });
    }, 50);

    const result = await waitForRunCompletion({
      runId,
      busPath: dbPath,
      pollIntervalMs: 30,
      timeoutMs: 20_000,
    });
    expect(result.status).toBe('completed');
    if (result.status !== 'completed') throw new Error('unreachable');
    expect(result.total).toBe(4);
  });

  it('emitRunFailed lands where waitForRunCompletion looks', async () => {
    const runId = 'roundtrip-2';
    emitLater(() => {
      emitRunFailed({ runId, durationMs: 100, error: 'kaboom' });
    }, 50);

    const result = await waitForRunCompletion({
      runId,
      busPath: dbPath,
      pollIntervalMs: 30,
      timeoutMs: 20_000,
    });
    expect(result.status).toBe('failed');
    if (result.status !== 'failed') throw new Error('unreachable');
    expect(result.error).toBe('kaboom');
  });
});
