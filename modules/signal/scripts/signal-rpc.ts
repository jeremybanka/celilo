/**
 * signal-cli JSON-RPC client.
 *
 * The transport seam is injectable so every branch below — including the ones
 * that only happen when Signal is unhappy — can be tested without a JVM, a
 * phone number, or a network.
 *
 * signal-cli speaks JSON-RPC 2.0 over HTTP when started with
 * `--http localhost:<port>`. Errors arrive as a JSON-RPC `error` member with a
 * 200 status, so a naive `response.ok` check reports success for a message
 * that was never delivered.
 */

export type JsonRpcTransport = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

export interface SignalRpcOptions {
  endpoint: string;
  account: string;
  transport: JsonRpcTransport;
}

interface JsonRpcResponse {
  result?: unknown;
  error?: { code: number; message: string };
}

export class SignalRpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'SignalRpcError';
  }
}

let nextId = 1;

async function call(options: SignalRpcOptions, method: string, params: unknown): Promise<unknown> {
  const response = await options.transport(options.endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  });

  const raw = await response.text();

  if (!response.ok) {
    throw new SignalRpcError(`signal-cli returned HTTP ${response.status}: ${raw.slice(0, 200)}`);
  }

  let parsed: JsonRpcResponse;
  try {
    parsed = JSON.parse(raw) as JsonRpcResponse;
  } catch {
    throw new SignalRpcError(`signal-cli returned non-JSON: ${raw.slice(0, 200)}`);
  }

  // A JSON-RPC error arrives with HTTP 200. Checking only response.ok would
  // report a message as sent when Signal rejected it.
  if (parsed.error) {
    throw new SignalRpcError(parsed.error.message, parsed.error.code);
  }

  return parsed.result;
}

export interface SendResult {
  timestamp: number;
}

/**
 * Per-recipient outcome inside a successful `send` response.
 * Verified against send-message-result.schema.json (signal-cli 0.14.6).
 */
interface SendMessageResultEntry {
  type?: string;
}

/**
 * Send a message to one recipient.
 *
 * `recipient` is singular and takes an array — verified against
 * `SendCommand.java` (`subparser.addArgument("recipient").nargs("*")`).
 *
 * Two ways this call reports failure, and BOTH must be checked:
 *
 *  1. a JSON-RPC `error` member inside an HTTP 200 (handled in `call`);
 *  2. a `result` with per-recipient entries whose `type` is not `SUCCESS`.
 *
 * The second exists because signal-cli only raises an error when NOTHING
 * succeeded (SendMessageResultUtils.outputResult:
 * `if (!sendMessageResults.hasSuccess())`). celilo sends to one recipient at a
 * time, so total and partial failure coincide today — but checking only
 * `error` is one group-send away from recording an undelivered page as sent,
 * which is the worst bug a notification transport can have.
 */
export async function sendMessage(
  options: SignalRpcOptions,
  recipient: string,
  body: string,
): Promise<SendResult> {
  const result = (await call(options, 'send', {
    account: options.account,
    recipient: [recipient],
    message: body,
  })) as { timestamp?: number; results?: SendMessageResultEntry[] } | undefined;

  const failures = (result?.results ?? []).filter((r) => r.type && r.type !== 'SUCCESS');
  if (failures.length > 0) {
    throw new SignalRpcError(
      `signal-cli did not deliver to ${recipient}: ${failures.map((f) => f.type).join(', ')}`,
    );
  }

  const timestamp = result?.timestamp;
  if (typeof timestamp !== 'number') {
    throw new SignalRpcError('signal-cli accepted the send but returned no timestamp');
  }
  return { timestamp };
}

export interface ReceivedEnvelope {
  envelope?: {
    source?: string;
    sourceNumber?: string;
    timestamp?: number;
    dataMessage?: { message?: string };
    /**
     * Transcript of a message sent from ANOTHER device on the same account.
     * A note-to-self — which is what every reply is when the route points at
     * the number the transport is linked to — arrives only in this shape.
     */
    syncMessage?: {
      sentMessage?: {
        destination?: string;
        destinationNumber?: string;
        timestamp?: number;
        message?: string;
      };
    };
  };
}

export interface InboundSignalMessage {
  senderAddress: string;
  body: string;
  receivedAt: number;
  messageId: string;
}

/**
 * Drain pending messages.
 *
 * signal-cli's `receive` returns everything queued since it was last called;
 * the server holds the cursor, so celilo does not pass one. Envelopes carrying
 * neither a data message nor a note-to-self transcript (delivery receipts,
 * typing indicators, transcripts of messages sent to third parties) are
 * dropped — they are not replies and would otherwise be interpreted as
 * unrecognised inbound.
 *
 * The note-to-self case is not an edge case: the transport enrols as a
 * SECONDARY DEVICE of the operator's own account (design R2), and a solo
 * operator's route points at their own number, so every page is a
 * note-to-self and so is every reply. Those arrive as
 * `syncMessage.sentMessage`, never as `dataMessage` — dropping them meant
 * acks could never work for the person who set the transport up (#460).
 */
export async function receiveMessages(options: SignalRpcOptions): Promise<InboundSignalMessage[]> {
  const result = (await call(options, 'receive', { account: options.account })) as
    | ReceivedEnvelope[]
    | undefined;

  if (!Array.isArray(result)) return [];

  const messages: InboundSignalMessage[] = [];
  const seen = new Set<string>();
  for (const item of result) {
    const envelope = item.envelope;
    if (!envelope) continue;

    const extracted = extractReply(envelope, options.account);
    if (!extracted) continue;

    const messageId = `${extracted.sender}:${extracted.timestamp}`;
    // The same logical reply can arrive both as a sync transcript and as a
    // normal envelope; the id keys on the message's own timestamp, so the
    // duplicate collapses here rather than acking twice.
    if (seen.has(messageId)) continue;
    seen.add(messageId);

    messages.push({
      senderAddress: extracted.sender,
      body: extracted.body,
      receivedAt: extracted.timestamp,
      messageId,
    });
  }
  return messages;
}

/**
 * The {sender, body, timestamp} of a reply, or null when the envelope is not
 * one. Split out because "is this a reply?" is the whole bug: a transcript of
 * a message sent to a THIRD PARTY is also a `syncMessage.sentMessage` and must
 * stay ignored — only a transcript addressed back to the linked account is a
 * note-to-self, and therefore a reply.
 */
function extractReply(
  envelope: NonNullable<ReceivedEnvelope['envelope']>,
  account: string,
): { sender: string; body: string; timestamp: number } | null {
  const body = envelope.dataMessage?.message;
  const sender = envelope.sourceNumber ?? envelope.source;
  if (body && sender) {
    return { sender, body, timestamp: envelope.timestamp ?? 0 };
  }

  const sent = envelope.syncMessage?.sentMessage;
  if (!sent?.message) return null;
  const destination = sent.destinationNumber ?? sent.destination;
  if (destination !== account) return null;
  return {
    sender: account,
    body: sent.message,
    timestamp: sent.timestamp ?? envelope.timestamp ?? 0,
  };
}

/**
 * Whether the daemon is up AND still linked.
 *
 * Reachability alone is not health: a device whose link has been revoked from
 * the primary phone answers HTTP perfectly well and cannot send anything.
 * Verified: `listAccounts` returns a bare array (`{"result":[]}` when nothing
 * is linked), so an empty result IS the revoked case.
 */
/**
 * Link state, with "never linked" kept distinct from "link revoked".
 *
 * They look identical to a boolean and mean opposite things operationally. A
 * fresh install has no accounts at all and is WAITING on a documented manual
 * step — the QR scan nobody can automate. A device whose link was revoked from
 * the primary phone had a working transport that has silently stopped being
 * able to send, which is the thing worth waking someone for.
 *
 * Collapsing them means either failing every first deploy or staying quiet
 * when the channel dies.
 */
export type LinkState = 'linked' | 'never_linked' | 'revoked';

export async function checkLinked(options: SignalRpcOptions): Promise<LinkState> {
  const accounts = (await call(options, 'listAccounts', {})) as
    | { accounts?: { number?: string }[] }
    | { number?: string }[]
    | undefined;

  const list = Array.isArray(accounts) ? accounts : (accounts?.accounts ?? []);
  if (list.some((entry) => entry?.number === options.account)) return 'linked';
  return list.length === 0 ? 'never_linked' : 'revoked';
}
