/**
 * Remote API server — `celilo api-serve --principal=<id>` (Slices 1–3).
 *
 * Invoked as the sshd forced command for an enrolled key, so it starts already
 * authenticated as `principal`. Reads `command`/`answer` messages as NDJSON on
 * stdin/stdout, authorizes each command against the principal's grants
 * (deny-by-default), and — if allowed — runs it as a child `celilo` process,
 * translating the child's protocol-mode output into `progress`/`log` and a
 * terminal `result`. While a command runs, a remote responder bridges the event
 * bus to the wire so mid-run `interview`s are answered by the client. Every
 * attempt is audited to stderr.
 */

import { createInterface } from 'node:readline';
import {
  API_PROTOCOL_VERSION,
  ClientMessageSchema,
  type ServerMessage,
  translateOutputLine,
} from '@celilo/core';
import { parseArguments } from '../cli/parser';
import { getEventBusPath } from '../config/paths';
import { isAuthorized } from '../services/api-access';
import { type WireInterview, startRemoteResponder } from '../services/remote-responder';

/** Exit code returned to the client when authz denies a command. */
const EXIT_PERMISSION_DENIED = 126;

function send(msg: ServerMessage): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function audit(principal: string, op: string, decision: string, exitCode?: number): void {
  const suffix = exitCode === undefined ? '' : ` exit=${exitCode}`;
  process.stderr.write(
    `[api-audit] principal=${principal} op=${op} decision=${decision}${suffix}\n`,
  );
}

/** Derive the `command`/`subcommand` an argv would run, via the real parser. */
function opOf(argv: string[]): { command: string; subcommand?: string; label: string } {
  const parsed = parseArguments(['bun', 'celilo', ...argv]);
  const label = parsed.subcommand ? `${parsed.command}:${parsed.subcommand}` : parsed.command;
  return { command: parsed.command, subcommand: parsed.subcommand, label };
}

/** Drain a child stream line-by-line, forwarding each line as a message. */
async function pumpLines(stream: ReadableStream<Uint8Array>): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      send(translateOutputLine(line));
      nl = buffer.indexOf('\n');
    }
  }
  if (buffer.length > 0) {
    send(translateOutputLine(buffer));
  }
}

/** Run an authorized command as a child; returns its exit code. */
async function runCommand(argv: string[]): Promise<number> {
  // Re-invoke this same CLI as a child. The child is non-TTY (piped stdout) so
  // ProgressDisplay resolves to protocol mode and emits `[progress:*]` markers.
  const child = Bun.spawn([process.execPath, Bun.main, ...argv], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });

  await Promise.all([pumpLines(child.stdout), pumpLines(child.stderr)]);
  const exitCode = await child.exited;
  send({ type: 'result', success: exitCode === 0, exitCode });
  return exitCode;
}

async function handleCommand(
  principal: string,
  argv: string[],
  busDbPath: string,
  ask: (interview: WireInterview) => Promise<unknown>,
): Promise<void> {
  const { command, subcommand, label } = opOf(argv);

  if (!(await isAuthorized(principal, command, subcommand))) {
    send({ type: 'error', error: `permission denied: "${principal}" is not granted "${label}"` });
    send({ type: 'result', success: false, exitCode: EXIT_PERMISSION_DENIED });
    audit(principal, label, 'deny');
    return;
  }

  // Bridge the bus to the wire so mid-run interviews reach the client.
  const responder = startRemoteResponder({ busDbPath, ask, emittedBy: `api:${principal}` });
  try {
    const exitCode = await runCommand(argv);
    audit(principal, label, 'allow', exitCode);
  } finally {
    responder.close();
  }
}

export async function apiServeMode(principal: string): Promise<void> {
  send({ type: 'ready', protocolVersion: API_PROTOCOL_VERSION });

  const busDbPath = getEventBusPath();
  const pendingAnswers = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();

  const ask = (interview: WireInterview): Promise<unknown> =>
    new Promise((resolve, reject) => {
      pendingAnswers.set(interview.id, { resolve, reject });
      send({
        type: 'interview',
        id: interview.id,
        scope: interview.scope,
        key: interview.key,
        kind: interview.kind,
        message: interview.message,
        description: interview.description,
        defaultValue: interview.defaultValue,
        placeholder: interview.placeholder,
        options: interview.options,
        required: interview.required,
      });
    });

  const rl = createInterface({ input: process.stdin, terminal: false });

  for await (const line of rl) {
    if (!line.trim()) continue;

    let msg: ReturnType<typeof ClientMessageSchema.parse>;
    try {
      msg = ClientMessageSchema.parse(JSON.parse(line));
    } catch (error) {
      send({ type: 'error', error: error instanceof Error ? error.message : String(error) });
      continue;
    }

    if (msg.type === 'answer') {
      const pending = pendingAnswers.get(msg.id);
      if (pending) {
        pendingAnswers.delete(msg.id);
        // `error` = the client couldn't reach a decider. Fail the waiting
        // command rather than letting the question fall back to its default.
        if (msg.error) pending.reject(new Error(msg.error));
        else pending.resolve(msg.value);
      }
      continue;
    }

    if (msg.type === 'command') {
      // Fire-and-forget so the read loop keeps consuming `answer` messages while
      // the command runs — mid-run interviews are answered in-flight.
      void handleCommand(principal, msg.argv, busDbPath, ask);
    }
  }

  process.exit(0);
}
