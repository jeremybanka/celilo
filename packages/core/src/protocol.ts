/**
 * Remote API wire protocol (Slice 1).
 *
 * A versioned, Zod-validated tagged union carried as NDJSON. This is the
 * transport-neutral message layer for driving the CLI over the wire — see
 * `openspec/changes/replace-ssh-cli-api/proposal.md` and
 * `openspec/changes/park-unanswerable-interviews/proposal.md`.
 *
 * The command crosses the wire as a *structured, validated* `argv` array —
 * never a shell string handed to `exec`.
 */

import { z } from 'zod';

export const API_PROTOCOL_VERSION = 1;

// ── client → server ──────────────────────────────────────────────────────

export const CommandMessageSchema = z.object({
  type: z.literal('command'),
  /** Structured argv (e.g. ["module", "list"]) — dispatched into runCli. */
  argv: z.array(z.string()).min(1),
});
export type CommandMessage = z.infer<typeof CommandMessageSchema>;

/** Client's answer to a server `interview` message, correlated by `id`. */
export const AnswerMessageSchema = z.object({
  type: z.literal('answer'),
  id: z.string(),
  value: z.unknown(),
});
export type AnswerMessage = z.infer<typeof AnswerMessageSchema>;

/**
 * "I cannot decide this" — the client had no way to reach a decider (no TTY, no
 * pre-staged answer) for the `interview` with this `id`.
 *
 * It is deliberately NOT an `answer`: the server must not resolve the question,
 * because a resolution of any shape consumes it and nobody else can then answer.
 * The server parks the command and replies `blocked` (celilo#609).
 */
export const UnanswerableMessageSchema = z.object({
  type: z.literal('unanswerable'),
  id: z.string(),
  reason: z.string(),
});
export type UnanswerableMessage = z.infer<typeof UnanswerableMessageSchema>;

/** Re-join a parked session's output stream. Authorized against its owner. */
export const AttachMessageSchema = z.object({
  type: z.literal('attach'),
  sessionId: z.string(),
});
export type AttachMessage = z.infer<typeof AttachMessageSchema>;

/**
 * Deliberately abandon a parked session before its TTL expires: the outstanding
 * query is answered `abandoned`, the command fails naming what was never
 * decided, and the record is retained.
 */
export const CancelMessageSchema = z.object({
  type: z.literal('cancel'),
  sessionId: z.string(),
});
export type CancelMessage = z.infer<typeof CancelMessageSchema>;

export const ClientMessageSchema = z.discriminatedUnion('type', [
  CommandMessageSchema,
  AnswerMessageSchema,
  UnanswerableMessageSchema,
  AttachMessageSchema,
  CancelMessageSchema,
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// ── server → client ──────────────────────────────────────────────────────

/** Handshake: server announces itself + the protocol version it speaks. */
export const ReadyMessageSchema = z.object({
  type: z.literal('ready'),
  protocolVersion: z.literal(API_PROTOCOL_VERSION),
});
export type ReadyMessage = z.infer<typeof ReadyMessageSchema>;

/**
 * A forwarded `ProgressDisplay` protocol-mode marker. Mirrors the markers
 * emitted by `packages/cli-display` in protocol mode (start/push/done/fail/sub
 * and the legacy instant `[progress]`).
 */
export const ProgressMessageSchema = z.object({
  type: z.literal('progress'),
  kind: z.enum(['start', 'push', 'done', 'fail', 'sub', 'message']),
  doing: z.string().optional(),
  done: z.string().optional(),
  message: z.string().optional(),
});
export type ProgressMessage = z.infer<typeof ProgressMessageSchema>;

/** A plain output line from the command that isn't a progress marker. */
export const LogMessageSchema = z.object({
  type: z.literal('log'),
  message: z.string(),
});
export type LogMessage = z.infer<typeof LogMessageSchema>;

/** Terminal message for a command run. */
export const ResultMessageSchema = z.object({
  type: z.literal('result'),
  success: z.boolean(),
  exitCode: z.number(),
  /**
   * Fleet-level conditions the operator should know about, regardless of what
   * they ran. Today that is exactly one thing: modules are paused
   * (openspec/changes/module-pause-lifecycle, design D7).
   *
   * Attached to EVERY result, including commands unrelated to the paused
   * modules, and that is the point — a pause switches off the alerting that
   * would otherwise report those modules as down, so the only remaining defence
   * is that the paused-ness is discovered incidentally, while doing something
   * else. A warning the operator has to go looking for does not do that job.
   *
   * Optional so an older client parses a newer server's result unchanged.
   */
  warnings: z.array(z.string()).optional(),
});
export type ResultMessage = z.infer<typeof ResultMessageSchema>;

/** Protocol-level error (malformed message, etc.) — distinct from a failed command. */
export const ErrorMessageSchema = z.object({
  type: z.literal('error'),
  error: z.string(),
});
export type ErrorMessage = z.infer<typeof ErrorMessageSchema>;

/**
 * A mid-run interview question forwarded from the server's event bus. The client
 * renders it, then replies with an `answer` carrying the same `id`. Mirrors the
 * generic `interview.required.*` payload (see bus-interview.ts).
 */
export const InterviewMessageSchema = z.object({
  type: z.literal('interview'),
  id: z.string(),
  /**
   * The question's stable identity (`interview.required.<scope>.<key>`). A
   * client can pre-stage an answer under `<scope>.<key>` — the same lookup key
   * `celilo events respond --values` uses. Optional so a client still parses
   * messages from an older server that didn't send them.
   */
  scope: z.string().optional(),
  key: z.string().optional(),
  kind: z.enum(['text', 'confirm', 'select', 'multiselect']),
  message: z.string(),
  description: z.string().optional(),
  defaultValue: z.string().optional(),
  placeholder: z.string().optional(),
  options: z
    .array(z.object({ value: z.string(), label: z.string(), hint: z.string().optional() }))
    .optional(),
  required: z.boolean().optional(),
});
export type InterviewMessage = z.infer<typeof InterviewMessageSchema>;

/**
 * Terminal-for-now: the command is parked on a question this client cannot
 * decide. The command is still alive server-side under `sessionId`; answer
 * `eventId` (`celilo events reply <eventId> <value>`) and `attach` to collect
 * the outcome. Not a failure and not a decline — nothing was decided yet.
 */
export const BlockedMessageSchema = z.object({
  type: z.literal('blocked'),
  sessionId: z.string(),
  /** Bus event id of the unanswered query, as a string. */
  eventId: z.string(),
  question: z.string(),
  /** The question's `<scope>.<key>`, when the server sent one. */
  key: z.string().optional(),
});
export type BlockedMessage = z.infer<typeof BlockedMessageSchema>;

export const ServerMessageSchema = z.discriminatedUnion('type', [
  ReadyMessageSchema,
  ProgressMessageSchema,
  LogMessageSchema,
  ResultMessageSchema,
  ErrorMessageSchema,
  InterviewMessageSchema,
  BlockedMessageSchema,
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

// ── translation ───────────────────────────────────────────────────────────

/**
 * Translate one line of the command's stdout into a server message. Progress
 * markers become structured `progress` messages; everything else is a `log`.
 *
 * ponytail: the marker grammar is duplicated from packages/cli-display's
 * ProgressDisplay (which *emits* it). If a third consumer appears, extract a
 * shared parser into @celilo/cli-display and have both sides import it.
 */
export function translateOutputLine(line: string): ProgressMessage | LogMessage {
  const startPush = line.match(/^\[progress:(start|push)\] (.*?) \| (.*)$/);
  if (startPush) {
    return {
      type: 'progress',
      kind: startPush[1] as 'start' | 'push',
      doing: startPush[2],
      done: startPush[3],
    };
  }

  const done = line.match(/^\[progress:done\](.*)$/);
  if (done) {
    const msg = done[1].trim();
    return { type: 'progress', kind: 'done', message: msg || undefined };
  }

  const fail = line.match(/^\[progress:fail\] (.*)$/);
  if (fail) {
    return { type: 'progress', kind: 'fail', message: fail[1] };
  }

  const sub = line.match(/^\[progress:sub\] (.*)$/);
  if (sub) {
    return { type: 'progress', kind: 'sub', message: sub[1] };
  }

  const legacy = line.match(/^\[progress\] (.*)$/);
  if (legacy) {
    return { type: 'progress', kind: 'message', message: legacy[1] };
  }

  return { type: 'log', message: line };
}
