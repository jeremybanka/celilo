/**
 * Remote transport for the MCP tools (Slice 1, design D4).
 *
 * Reuses `@celilo/core` `runRemoteClient` — the same typed SSH/NDJSON round trip
 * the CLI uses — rather than reshelling `celilo --remote` and scraping text.
 * Two thin additions the MCP needs:
 *
 *  1. Key routing (D2): the RO and RW principals share one dest
 *     (`celilo-api@<server>`) and differ only by key, so we spawn
 *     `ssh -T -i <identityFile>` to select the principal.
 *  2. Output capture: `runRemoteClient` renders progress/log to a display and
 *     returns only an exit code. We pass a capturing DisplayWriter so the tool
 *     can return `{ success, exitCode, output }` for the LLM to reason over.
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import type { DisplayWriter } from '@celilo/cli-display';
import {
  EXIT_BLOCKED,
  InterviewUnanswerableError,
  type RemoteOutcome,
  type RemoteTransport,
  attachRemoteClient,
  cancelRemoteClient,
  interviewKey,
  runRemoteClient,
} from '@celilo/core';

/**
 * Adapt a Node child process to the core `RemoteTransport` (web-stream) shape —
 * plain `node:child_process`, no Bun runtime dependency, so the published
 * `@celilo/mcp` runs on Node. Shared by the ssh transport (production) and the
 * runtime test's local `api-serve` spawn, so both exercise the same adapter.
 */
export function childProcessTransport(proc: ChildProcess): RemoteTransport {
  if (!proc.stdout || !proc.stdin)
    throw new Error('child process was not spawned with piped stdio');
  return {
    stdin: { write: (chunk: string) => void proc.stdin?.write(chunk) },
    stdout: Readable.toWeb(proc.stdout) as unknown as ReadableStream<Uint8Array>,
    kill: () => void proc.kill(),
    exited: new Promise<number>((resolve) => proc.once('exit', (code) => resolve(code ?? 0))),
  };
}

/**
 * ssh args to select a principal by key with no connection sharing.
 *
 * -T: no pty (raw NDJSON pipe). -i: force the principal's key. -o
 * IdentitiesOnly=yes so a loaded agent key can't shadow the one we mean.
 * ControlMaster=no + ControlPath=none: the RO and RW principals share one dest
 * (celilo-api@<server>) and differ only by key, so an operator ssh config that
 * multiplexes (Host * ControlMaster auto — %C hashes user+host, not the key)
 * would collapse both onto whichever master connected first (RO), silently
 * running every write as RO -> denied (126). Refusing to use or create a shared
 * master keeps the principals isolated regardless of the operator's ssh config.
 * (ce-h86)
 */
export function sshArgs(identityFile: string, dest: string): string[] {
  return [
    '-T',
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    '-i',
    identityFile,
    dest,
  ];
}

/**
 * ssh children this process has open, so exiting doesn't abandon them (celilo#921).
 *
 * Node does not kill spawned children when it exits, and the MCP server is
 * restarted freely by Claude Code's MCP subsystem. Every restart therefore
 * orphaned whatever ssh clients were in flight: they reparent to init, keep
 * their sockets ESTABLISHED, and keep an `api-serve` resident on the far end.
 * 656 of them accumulated on one machine and threw celilo-mgr into MaxStartups
 * throttling — an SSH lockout of the control plane.
 */
const liveSshChildren = new Set<ChildProcess>();
let reaperInstalled = false;

function reapOnExit(proc: ChildProcess): ChildProcess {
  liveSshChildren.add(proc);
  proc.once('exit', () => liveSshChildren.delete(proc));
  if (!reaperInstalled) {
    reaperInstalled = true;
    const killAll = () => {
      for (const child of liveSshChildren) child.kill();
    };
    process.once('exit', killAll);
    // Installing a signal handler suppresses node's default termination, so
    // these have to exit for us — reaping and then staying alive would be a
    // worse leak than the one we are fixing.
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => {
        killAll();
        process.exit(128 + (signal === 'SIGINT' ? 2 : 15));
      });
    }
  }
  return proc;
}

/** Build a `runRemoteClient` transport factory that selects a principal by key. */
export function sshTransportWith(identityFile: string): (dest: string) => RemoteTransport {
  return (dest: string) =>
    childProcessTransport(
      reapOnExit(
        spawn('ssh', sshArgs(identityFile, dest), {
          stdio: ['pipe', 'pipe', 'inherit'],
        }),
      ),
    );
}

export interface RemoteResult {
  success: boolean;
  exitCode: number;
  /** Captured progress + log output from the command. */
  output: string;
  /**
   * Set when the command parked on a question this call could not answer. The
   * command is NOT failed and NOT declined — it is alive server-side under
   * `sessionId`. Answer `eventId` with `celilo events reply`, then collect the
   * outcome by attaching to `sessionId` (celilo#609).
   */
  blocked?: {
    sessionId: string;
    eventId: string;
    question: string;
    /** The question's `<scope>.<key>` — also the `answers` key to pre-stage. */
    key?: string;
  };
}

/**
 * Answers the MCP driver pre-staged for this call, keyed `<scope>.<key>` — the
 * same lookup `celilo events respond --values` uses for its `interview` map.
 */
export type PreStagedAnswers = Record<string, unknown>;

/**
 * Render a mid-run interview from pre-staged answers.
 *
 * There is no side channel for an in-flight MCP tool call, so the driver
 * supplies its decisions up front. An unmatched question aborts the command
 * with the key to supply — the driver reads it, re-runs the tool with that
 * answer, and no human is involved. What it must never do is invent an answer:
 * there is no TTY here, and a fabricated default is what made a live rollout
 * report "operator declined" for a question nobody saw.
 */
export function answersRenderer(answers: PreStagedAnswers) {
  return async (iv: Parameters<typeof interviewKey>[0]): Promise<unknown> => {
    const key = interviewKey(iv);
    if (key && key in answers) return answers[key];
    throw new InterviewUnanswerableError(
      `Unanswered question: "${iv.message}"${key ? ` (${key})` : ''}. ` +
        `Re-run this tool with answers${key ? `={"${key}": <answer>}` : ' set for it'}.`,
    );
  };
}

/**
 * Run a command over the remote API with the given key and capture its output.
 * `openTransport` is injectable so tests exercise the round trip without SSH.
 */
export async function runRemoteCapture(
  dest: string,
  argv: string[],
  identityFile: string,
  opts: {
    openTransport?: (dest: string) => RemoteTransport;
    answers?: PreStagedAnswers;
  } = {},
): Promise<RemoteResult> {
  const lines: string[] = [];
  const out: DisplayWriter = {
    write: (s: string) => {
      lines.push(s);
    },
    // Force protocol mode in the local ProgressDisplay: no ANSI animation, just
    // plain markers/lines we can capture and hand back as text.
    isTTY: false,
  };

  const outcome = await runRemoteClient(dest, argv, {
    openTransport: opts.openTransport ?? sshTransportWith(identityFile),
    out,
    renderInterview: answersRenderer(opts.answers ?? {}),
    onBlocked: 'return',
  });

  return toResult(outcome, lines);
}

function toResult(outcome: RemoteOutcome, lines: string[]): RemoteResult {
  const output = lines.join('').trim();
  if (outcome.status === 'blocked') {
    return {
      success: false,
      exitCode: EXIT_BLOCKED,
      output,
      blocked: {
        sessionId: outcome.sessionId,
        eventId: outcome.eventId,
        question: outcome.question,
        key: outcome.key,
      },
    };
  }
  return { success: outcome.exitCode === 0, exitCode: outcome.exitCode, output };
}

/**
 * Re-join a parked session and collect what it produced while nobody was
 * attached, plus its terminal result. The other half of a `blocked` return.
 */
export function attachRemoteCapture(
  dest: string,
  sessionId: string,
  identityFile: string,
  opts: { openTransport?: (dest: string) => RemoteTransport } = {},
): Promise<RemoteResult> {
  return captureSession(attachRemoteClient, dest, sessionId, identityFile, opts);
}

/** Abandon a parked session deliberately rather than waiting for its TTL. */
export function cancelRemoteCapture(
  dest: string,
  sessionId: string,
  identityFile: string,
  opts: { openTransport?: (dest: string) => RemoteTransport } = {},
): Promise<RemoteResult> {
  return captureSession(cancelRemoteClient, dest, sessionId, identityFile, opts);
}

async function captureSession(
  drive: (
    dest: string,
    sessionId: string,
    opts: Parameters<typeof attachRemoteClient>[2],
  ) => Promise<RemoteOutcome>,
  dest: string,
  sessionId: string,
  identityFile: string,
  opts: { openTransport?: (dest: string) => RemoteTransport },
): Promise<RemoteResult> {
  const lines: string[] = [];
  const out: DisplayWriter = {
    write: (s: string) => {
      lines.push(s);
    },
    isTTY: false,
  };

  const outcome = await drive(dest, sessionId, {
    openTransport: opts.openTransport ?? sshTransportWith(identityFile),
    out,
    renderInterview: answersRenderer({}),
    onBlocked: 'return',
  });

  return toResult(outcome, lines);
}
