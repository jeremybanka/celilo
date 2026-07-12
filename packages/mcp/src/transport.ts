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

import type { DisplayWriter } from '@celilo/cli-display';
import { type RemoteTransport, runRemoteClient } from '@celilo/core';

/** Build a `runRemoteClient` transport factory that selects a principal by key. */
export function sshTransportWith(identityFile: string): (dest: string) => RemoteTransport {
  return (dest: string) => {
    // -T: no pty (raw NDJSON pipe). -i: force the principal's key. -o
    // IdentitiesOnly=yes so a loaded agent key can't shadow the one we mean.
    const proc = Bun.spawn(
      ['ssh', '-T', '-o', 'IdentitiesOnly=yes', '-i', identityFile, dest],
      { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
    );
    return {
      stdin: proc.stdin,
      stdout: proc.stdout,
      kill: () => proc.kill(),
      exited: proc.exited,
    };
  };
}

export interface RemoteResult {
  success: boolean;
  exitCode: number;
  /** Captured progress + log output from the command. */
  output: string;
}

/**
 * Run a command over the remote API with the given key and capture its output.
 * `openTransport` is injectable so tests exercise the round trip without SSH.
 */
export async function runRemoteCapture(
  dest: string,
  argv: string[],
  identityFile: string,
  opts: { openTransport?: (dest: string) => RemoteTransport } = {},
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
  });

  return { success: exitCode === 0, exitCode, output: lines.join('').trim() };
}
