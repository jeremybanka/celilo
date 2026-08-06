/**
 * Remote API client — `celilo --remote <dest> <command...>` (Slice 2c).
 *
 * SSHes to <dest> (whose sshd forced command runs `api-serve --principal=…`),
 * ships the command as a structured argv over the NDJSON protocol, renders the
 * streamed `progress`/`log` through the local ProgressDisplay, and exits with
 * the command's exit code. Reuses the system `ssh` client, so keys, known_hosts,
 * agent, and ~/.ssh/config all apply — execution is remote, presentation local.
 */

import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { type DisplayWriter, ProgressDisplay } from '@celilo/cli-display';
import * as clack from '@clack/prompts';
import { type InterviewMessage, type ServerMessage, ServerMessageSchema } from './protocol';

const REMOTE_FLAG = '--remote';

/** Stable `<scope>.<key>` identity for a forwarded question, when the server sent one. */
export function interviewKey(iv: InterviewMessage): string | null {
  return iv.scope && iv.key ? `${iv.scope}.${iv.key}` : null;
}

/**
 * Thrown by a renderer that has no way to reach a decider. `runRemoteClient`
 * turns it into an `answer` carrying `error`, so the server fails the waiting
 * command loudly rather than the question resolving to its default.
 */
export class InterviewUnanswerableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InterviewUnanswerableError';
  }
}

/**
 * Render a forwarded interview via clack, returning the operator's answer.
 *
 * Refuses to prompt when stdin isn't a TTY. clack reads keypresses off stdin
 * whether or not it is a terminal, so on a piped stdin (an MCP server's
 * JSON-RPC stream, a CI harness) the very next newline submits the prompt at
 * its `initialValue` — i.e. the question's `defaultValue` — and the answer
 * looks exactly like a considered human decision. That is how a live rollout
 * came to report "operator declined" for a breaking update nobody was asked
 * about. A client with no terminal must say so instead of guessing.
 */
async function defaultRenderInterview(iv: InterviewMessage): Promise<unknown> {
  if (!process.stdin.isTTY) {
    const key = interviewKey(iv);
    throw new InterviewUnanswerableError(
      `Cannot answer "${iv.message}"${key ? ` (${key})` : ''}: stdin isn't a terminal and no answer was pre-staged.`,
    );
  }
  const options = (iv.options ?? []).map((o) => ({ value: o.value, label: o.label, hint: o.hint }));
  let result: unknown;
  switch (iv.kind) {
    case 'confirm':
      result = await clack.confirm({
        message: iv.message,
        initialValue: iv.defaultValue === 'true',
      });
      break;
    case 'select':
      result = await clack.select({ message: iv.message, options });
      break;
    case 'multiselect':
      result = await clack.multiselect({
        message: iv.message,
        options,
        required: iv.required ?? false,
      });
      break;
    default:
      result = await clack.text({
        message: iv.message,
        defaultValue: iv.defaultValue,
        placeholder: iv.placeholder,
      });
  }
  if (clack.isCancel(result)) {
    clack.cancel('Cancelled.');
    process.exit(130);
  }
  return result;
}

/** Minimal transport surface — satisfied by a `node:child_process` spawn of `ssh`. */
export interface RemoteTransport {
  stdin: { write(chunk: string): void; flush?(): number | Promise<number> };
  stdout: ReadableStream<Uint8Array>;
  kill(): void;
  exited: Promise<number>;
}

/**
 * Resolve the remote target from a leading `--remote <dest>` / `--remote=<dest>`
 * or the `CELILO_REMOTE` env. Returns null for a local invocation.
 */
export function resolveRemote(
  argv: string[],
  remoteEnv: string | undefined = process.env.CELILO_REMOTE,
): { dest: string; commandArgv: string[] } | null {
  const rest = argv.slice(2);

  if (rest[0] === REMOTE_FLAG && rest[1]) {
    return { dest: rest[1], commandArgv: rest.slice(2) };
  }
  if (rest[0]?.startsWith(`${REMOTE_FLAG}=`)) {
    return { dest: rest[0].slice(REMOTE_FLAG.length + 1), commandArgv: rest.slice(1) };
  }
  if (remoteEnv) {
    return { dest: remoteEnv, commandArgv: rest };
  }
  return null;
}

function openSshTransport(dest: string): RemoteTransport {
  // -T: no pseudo-tty — we want a raw NDJSON pipe. stderr inherits so ssh's own
  // diagnostics (host-key prompts, connection failures) reach the operator.
  // Plain `node:child_process` (works on Node and Bun) — no Bun runtime dep.
  const proc = spawn('ssh', ['-T', dest], { stdio: ['pipe', 'pipe', 'inherit'] });
  if (!proc.stdout || !proc.stdin) throw new Error('ssh was not spawned with piped stdio');
  return {
    stdin: { write: (chunk: string) => void proc.stdin?.write(chunk) },
    stdout: Readable.toWeb(proc.stdout) as unknown as ReadableStream<Uint8Array>,
    kill: () => void proc.kill(),
    exited: new Promise<number>((resolve) => proc.once('exit', (code) => resolve(code ?? 0))),
  };
}

/** Apply one server message to the local display; returns an exit code if terminal. */
function applyMessage(
  msg: ServerMessage,
  display: ProgressDisplay,
  out: DisplayWriter,
): number | null {
  switch (msg.type) {
    case 'ready':
      return null;
    case 'progress':
      switch (msg.kind) {
        case 'start':
          display.startStep(msg.doing ?? '', msg.done ?? '');
          break;
        case 'push':
          display.pushStep(msg.doing ?? '', msg.done ?? '');
          break;
        case 'done':
          display.doneStep(msg.message);
          break;
        case 'fail':
          display.failStep(msg.message ?? '');
          break;
        case 'sub':
          display.subEvent(msg.message ?? '');
          break;
        case 'message':
          display.instantEvent(msg.message ?? '');
          break;
      }
      return null;
    case 'log':
      // Nest under the active step so the footer isn't corrupted; otherwise print.
      if (display.hasPending) {
        display.subEvent(msg.message);
      } else {
        out.write(`${msg.message}\n`);
      }
      return null;
    case 'error':
      process.stderr.write(`${msg.error}\n`);
      return null;
    case 'interview':
      // Handled by the caller (needs the transport to reply) — never reached here.
      return null;
    case 'result':
      return msg.exitCode;
  }
}

export async function runRemoteClient(
  dest: string,
  argv: string[],
  opts: {
    openTransport?: (dest: string) => RemoteTransport;
    out?: DisplayWriter;
    renderInterview?: (interview: InterviewMessage) => Promise<unknown>;
  } = {},
): Promise<number> {
  if (argv.length === 0) {
    process.stderr.write(
      'celilo --remote <dest> requires a command (e.g. celilo --remote host module list)\n',
    );
    return 2;
  }

  const openTransport = opts.openTransport ?? openSshTransport;
  const out = opts.out ?? process.stdout;
  const renderInterview = opts.renderInterview ?? defaultRenderInterview;
  const display = new ProgressDisplay({ out });

  const transport = openTransport(dest);
  transport.stdin.write(`${JSON.stringify({ type: 'command', argv })}\n`);
  await transport.stdin.flush?.();

  let resultExit: number | null = null;
  const decoder = new TextDecoder();
  let buffer = '';

  outer: for await (const chunk of transport.stdout) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf('\n');
      if (!line.trim()) continue;

      let msg: ServerMessage;
      try {
        msg = ServerMessageSchema.parse(JSON.parse(line));
      } catch {
        // Non-protocol line (e.g. an ssh notice) — pass through.
        out.write(`${line}\n`);
        continue;
      }

      if (msg.type === 'interview') {
        let answer: { type: 'answer'; id: string; value: unknown; error?: string };
        try {
          answer = { type: 'answer', id: msg.id, value: await renderInterview(msg) };
        } catch (err) {
          // Never fabricate an answer: tell the server we can't decide, and let
          // it fail the waiting command with this message.
          answer = {
            type: 'answer',
            id: msg.id,
            value: null,
            error: err instanceof Error ? err.message : String(err),
          };
        }
        transport.stdin.write(`${JSON.stringify(answer)}\n`);
        await transport.stdin.flush?.();
        continue;
      }

      const exit = applyMessage(msg, display, out);
      if (exit !== null) {
        resultExit = exit;
        break outer;
      }
    }
  }

  if (resultExit !== null) {
    // Server is still looping awaiting more input — tear it down.
    transport.kill();
    return resultExit;
  }

  // Stream ended without a result — surface the transport's exit (ssh failure).
  return transport.exited;
}
