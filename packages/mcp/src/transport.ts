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
  InterviewUnanswerableError,
  type RemoteTransport,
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

/** Build a `runRemoteClient` transport factory that selects a principal by key. */
export function sshTransportWith(identityFile: string): (dest: string) => RemoteTransport {
  return (dest: string) =>
    childProcessTransport(
      spawn('ssh', sshArgs(identityFile, dest), {
        stdio: ['pipe', 'pipe', 'inherit'],
      }),
    );
}

export interface RemoteResult {
  success: boolean;
  exitCode: number;
  /** Captured progress + log output from the command. */
  output: string;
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

  const exitCode = await runRemoteClient(dest, argv, {
    openTransport: opts.openTransport ?? sshTransportWith(identityFile),
    out,
    renderInterview: answersRenderer(opts.answers ?? {}),
  });

  return { success: exitCode === 0, exitCode, output: lines.join('').trim() };
}
