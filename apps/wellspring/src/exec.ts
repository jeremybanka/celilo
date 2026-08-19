/**
 * Bounded, shell-free command execution.
 *
 * Every external command wellspring runs goes through `run`. Two properties
 * matter and neither is negotiable:
 *
 * - **No shell.** Commands are argument arrays handed to `execve`. There is no
 *   string to escape and therefore no escaping bug.
 * - **Bounded.** Every invocation has its own timeout, and the whole run shares
 *   a `Deadline` so one wedged probe cannot eat the run budget. A probe that
 *   does not answer is a *result* (`timedOut`), never a hang.
 *
 * `CommandRunner` is the single injected I/O seam for the rungs. Every rung
 * takes one, so every rung is testable against captured fixtures with no
 * network and no macOS.
 */

/** Absolute paths to the base-macOS tools wellspring wraps. */
export const TOOL = {
  ping: '/sbin/ping',
  nc: '/usr/bin/nc',
  dig: '/usr/bin/dig',
  curl: '/usr/bin/curl',
  scutil: '/usr/sbin/scutil',
  netstat: '/usr/sbin/netstat',
  ipconfig: '/usr/sbin/ipconfig',
  networksetup: '/usr/sbin/networksetup',
  route: '/sbin/route',
  arp: '/usr/sbin/arp',
  ifconfig: '/sbin/ifconfig',
  pfctl: '/sbin/pfctl',
  /** Homebrew, not base macOS. Absence is the §3.3 blind spot, not an error. */
  wg: 'wg',
} as const;

export interface RunResult {
  argv: readonly string[];
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export type CommandRunner = (
  argv: readonly string[],
  timeoutMs: number,
  /** Fires when the run is cut short. In-flight children are killed. */
  signal?: AbortSignal,
) => Promise<RunResult>;

/**
 * The total run budget. Per-probe timeouts are clamped to whatever is left, so
 * the sum of probes cannot exceed the budget the operator asked for.
 */
export class Deadline {
  /**
   * Raised by `expire()`, so cutting the budget reaches commands ALREADY
   * RUNNING and not merely the ones not started yet. Clamping alone cannot do
   * that: an in-flight probe was handed its timeout when it spawned, and its
   * kill-timer is already armed with that value.
   */
  private readonly controller = new AbortController();

  private constructor(private endsAtMs: number) {}

  /** Pass to `run` so an expired budget kills the child. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  static in(ms: number): Deadline {
    return new Deadline(Date.now() + ms);
  }

  remainingMs(): number {
    return Math.max(0, this.endsAtMs - Date.now());
  }

  expired(): boolean {
    return this.remainingMs() === 0;
  }

  /** The timeout to actually use for a probe that wants `wantMs`. */
  clamp(wantMs: number): number {
    return Math.min(wantMs, this.remainingMs());
  }

  /**
   * Cut the budget short, now.
   *
   * Every pending probe clamps to 0 and returns immediately as timed out, and
   * every probe ALREADY RUNNING is killed through `signal`. This is what `esc`
   * uses to skip slow probes, so the report assembles from what completed.
   *
   * The signal is why this is honest. Clamping alone leaves in-flight probes
   * running to their original timeout, so `esc` on a wedged 8-second probe sat
   * for the full 8 seconds while claiming to have skipped it — pressing it was
   * a no-op exactly when it mattered most.
   */
  expire(): void {
    this.endsAtMs = Date.now();
    this.controller.abort();
  }
}

const DECODER = new TextDecoder();

async function readAll(stream: ReadableStream<Uint8Array> | number | undefined): Promise<string> {
  if (!stream || typeof stream === 'number') return '';
  return DECODER.decode(await new Response(stream).arrayBuffer());
}

/** Spawn `argv` with no shell, killing it after `timeoutMs`. Never throws. */
export const run: CommandRunner = async (argv, timeoutMs, signal) => {
  const startedAt = Date.now();
  const fail = (stderr: string): RunResult => ({
    argv,
    code: -1,
    stdout: '',
    stderr,
    timedOut: false,
    durationMs: Date.now() - startedAt,
  });

  if (timeoutMs <= 0) return { ...fail('run budget exhausted'), timedOut: true };
  if (signal?.aborted) return { ...fail('cancelled'), timedOut: true };

  let proc: Bun.Subprocess<'ignore', 'pipe', 'pipe'>;
  try {
    proc = Bun.spawn({
      cmd: [...argv],
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
  } catch (error) {
    // Missing binary, EPERM, … — a result, not an exception the caller handles.
    return fail(error instanceof Error ? error.message : String(error));
  }

  // The timeout must bound the CALL, not just signal the child.
  //
  // Killing the process and then awaiting its output streams is not bounded:
  // a grandchild inherits the pipe's write end, so SIGKILL on the parent leaves
  // the stream open and the await never returns. Observed with
  // `celilo --remote`, which spawns ssh — an 8s probe sat for 29s and the run
  // looked hung. "Every probe is bounded" was a claim, not a property.
  //
  // So the drain RACES the timeout, and a timed-out call returns whatever it
  // has rather than waiting for a stream nobody will close.
  let timedOut = false;
  let killer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const expired = new Promise<'timeout'>((resolve) => {
    const stop = () => {
      timedOut = true;
      proc.kill('SIGKILL');
      resolve('timeout');
    };
    killer = setTimeout(stop, timeoutMs);
    onAbort = stop;
    signal?.addEventListener('abort', stop, { once: true });
  });

  const drained = Promise.all([readAll(proc.stdout), readAll(proc.stderr), proc.exited]);

  try {
    const settled = await Promise.race([drained, expired]);
    if (settled === 'timeout') {
      return {
        argv,
        code: -1,
        stdout: '',
        stderr: 'timed out',
        timedOut: true,
        durationMs: Date.now() - startedAt,
      };
    }
    const [stdout, stderr, code] = settled;
    return { argv, code, stdout, stderr, timedOut, durationMs: Date.now() - startedAt };
  } finally {
    clearTimeout(killer);
    // Removed explicitly: one listener per probe against a signal that lives
    // for the whole run would accumulate across every probe in the ladder.
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
};
