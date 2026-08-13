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
import {
  type DisplayWriter,
  ProgressDisplay,
  isCancel,
  cancel as uiCancel,
  confirm as uiConfirm,
  multiselect as uiMultiselect,
  select as uiSelect,
  text as uiText,
} from '@celilo/cli-display';
import {
  type ClientMessage,
  type InterviewMessage,
  type ServerMessage,
  ServerMessageSchema,
} from './protocol';

const REMOTE_FLAG = '--remote';

/** Stable `<scope>.<key>` identity for a forwarded question, when the server sent one. */
export function interviewKey(iv: InterviewMessage): string | null {
  return iv.scope && iv.key ? `${iv.scope}.${iv.key}` : null;
}

/**
 * Thrown by a renderer that has no way to reach a decider. `runRemoteClient`
 * turns it into an `unanswerable` message — never an `answer` — so the server
 * parks the command with the question still standing rather than resolving it
 * (to a default, or to anything else) on nobody's authority.
 */
export class InterviewUnanswerableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InterviewUnanswerableError';
  }
}

/**
 * Render a forwarded interview on the terminal, returning the operator's answer.
 *
 * Refuses to prompt when stdin isn't a TTY, and keeps its own check rather than
 * relying on the prompt layer's: this is the boundary that must produce an
 * `unanswerable` message, not an exception. The hazard it guards against is
 * specific — a prompt that reads keypresses off a non-terminal stdin (an MCP
 * server's JSON-RPC stream, a CI harness) takes the very next newline as a
 * submit at the question's `defaultValue`, and the answer is indistinguishable
 * from a considered human decision. That is how a live rollout came to report
 * "operator declined" for a breaking update nobody was asked about. A client
 * with no terminal must say so instead of guessing.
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
      result = await uiConfirm({
        message: iv.message,
        initialValue: iv.defaultValue === 'true',
      });
      break;
    case 'select':
      result = await uiSelect({ message: iv.message, options });
      break;
    case 'multiselect':
      result = await uiMultiselect({
        message: iv.message,
        options,
        required: iv.required ?? false,
      });
      break;
    default:
      result = await uiText({
        message: iv.message,
        defaultValue: iv.defaultValue,
        placeholder: iv.placeholder,
      });
  }
  if (isCancel(result)) {
    uiCancel('Cancelled.');
    process.exit(130);
  }
  return result;
}

/** Minimal transport surface — satisfied by a `node:child_process` spawn of `ssh`. */
export interface RemoteTransport {
  stdin: {
    write(chunk: string): void;
    flush?(): number | Promise<number>;
    /**
     * Close our end without tearing the server down. Used when a command parks:
     * killing the transport kills the session we specifically want to survive.
     */
    end?(): void;
  };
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
    stdin: {
      write: (chunk: string) => void proc.stdin?.write(chunk),
      end: () => void proc.stdin?.end(),
    },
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
    case 'blocked':
      // Handled by the caller (needs the transport to reply) — never reached here.
      return null;
    case 'result':
      return msg.exitCode;
  }
}

/**
 * How a remote run ended. `blocked` is not a failure and not a decline: the
 * command is parked server-side on a question this client could not decide, and
 * is still alive under `sessionId`.
 */
export type RemoteOutcome =
  | { status: 'result'; exitCode: number }
  | { status: 'blocked'; sessionId: string; eventId: string; question: string; key?: string };

/** Exit code a caller reports when a command parked rather than finishing. */
export const EXIT_BLOCKED = 75; // EX_TEMPFAIL — try again once it's answered.

interface StreamOptions {
  out: DisplayWriter;
  display: ProgressDisplay;
  renderInterview: (interview: InterviewMessage) => Promise<unknown>;
  /**
   * What to do with a `blocked` message. A caller that *is* a decider (an
   * operator at a terminal) keeps waiting; a headless one returns so it can
   * answer out-of-band and attach later.
   */
  onBlocked: 'return' | 'wait';
}

/** Read the server's NDJSON stream until it goes terminal. */
async function consumeStream(
  transport: RemoteTransport,
  opts: StreamOptions,
): Promise<RemoteOutcome | null> {
  const { out, display, renderInterview } = opts;
  const decoder = new TextDecoder();
  let buffer = '';

  for await (const chunk of transport.stdout) {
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
        let reply: string;
        try {
          const value = await renderInterview(msg);
          reply = JSON.stringify({ type: 'answer', id: msg.id, value });
        } catch (err) {
          // Never fabricate an answer, and never resolve the question at all:
          // say we can't decide and let the server park it.
          reply = JSON.stringify({
            type: 'unanswerable',
            id: msg.id,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
        transport.stdin.write(`${reply}\n`);
        await transport.stdin.flush?.();
        continue;
      }

      if (msg.type === 'blocked') {
        if (opts.onBlocked === 'wait') {
          out.write(
            `Waiting on: ${msg.question} (answer with: celilo events reply ${msg.eventId} <value>)\n`,
          );
          continue;
        }
        return {
          status: 'blocked',
          sessionId: msg.sessionId,
          eventId: msg.eventId,
          question: msg.question,
          key: msg.key,
        };
      }

      const exit = applyMessage(msg, display, out);
      if (exit !== null) return { status: 'result', exitCode: exit };
    }
  }
  return null;
}

export interface RemoteClientOptions {
  openTransport?: (dest: string) => RemoteTransport;
  out?: DisplayWriter;
  renderInterview?: (interview: InterviewMessage) => Promise<unknown>;
  onBlocked?: 'return' | 'wait';
}

export async function runRemoteClient(
  dest: string,
  argv: string[],
  opts: RemoteClientOptions = {},
): Promise<RemoteOutcome> {
  if (argv.length === 0) {
    process.stderr.write(
      'celilo --remote <dest> requires a command (e.g. celilo --remote host module list)\n',
    );
    return { status: 'result', exitCode: 2 };
  }

  return openAndConsume(dest, { type: 'command', argv }, opts);
}

/**
 * Re-join a parked session: replays the output produced while nobody was
 * attached, then streams the rest through to the terminal `result`.
 */
export function attachRemoteClient(
  dest: string,
  sessionId: string,
  opts: RemoteClientOptions = {},
): Promise<RemoteOutcome> {
  return openAndConsume(dest, { type: 'attach', sessionId }, opts);
}

/**
 * Deliberately abandon a parked session: its outstanding question is answered
 * `abandoned` and the command fails naming what was never decided. The
 * operator-initiated counterpart to the TTL reaper.
 */
export function cancelRemoteClient(
  dest: string,
  sessionId: string,
  opts: RemoteClientOptions = {},
): Promise<RemoteOutcome> {
  return openAndConsume(dest, { type: 'cancel', sessionId }, opts);
}

/** Open a transport, send one opening message, and consume until terminal. */
async function openAndConsume(
  dest: string,
  opening: ClientMessage,
  opts: RemoteClientOptions,
): Promise<RemoteOutcome> {
  const openTransport = opts.openTransport ?? openSshTransport;
  const out = opts.out ?? process.stdout;
  const transport = openTransport(dest);
  transport.stdin.write(`${JSON.stringify(opening)}\n`);
  await transport.stdin.flush?.();

  const outcome = await consumeStream(transport, {
    out,
    display: new ProgressDisplay({ out }),
    renderInterview: opts.renderInterview ?? defaultRenderInterview,
    // A terminal operator is a decider, so they wait rather than being handed a
    // session id to answer out-of-band.
    onBlocked: opts.onBlocked ?? (process.stdin.isTTY ? 'wait' : 'return'),
  });

  if (outcome?.status === 'blocked') {
    // Do NOT kill: the command is parked and must outlive us. Close our stdin
    // and leave; the server keeps the child and buffers its output.
    transport.stdin.end?.();
    return outcome;
  }

  // Server is still looping awaiting more input — tear our end down.
  transport.kill();
  if (outcome) return outcome;

  // Stream ended without a terminal message — surface the transport's exit.
  return { status: 'result', exitCode: await transport.exited };
}
