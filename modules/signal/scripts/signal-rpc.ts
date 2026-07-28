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

export interface JsonRpcTransport {
  (url: string, init: { method: string; headers: Record<string, string>; body: string }): Promise<{
    ok: boolean;
    status: number;
    text(): Promise<string>;
  }>;
}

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
 * Send a message to one recipient.
 *
 * `recipient` is an E.164 number. signal-cli returns the message timestamp,
 * which is Signal's message identifier — we surface it as `messageId` so a
 * delivery can be correlated in signal-cli's own logs during troubleshooting.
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
  })) as { timestamp?: number } | undefined;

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
 * the server holds the cursor, so celilo does not pass one. Envelopes without
 * a data message (delivery receipts, typing indicators, sync messages) are
 * dropped — they are not replies and would otherwise be interpreted as
 * unrecognised inbound.
 */
export async function receiveMessages(
  options: SignalRpcOptions,
): Promise<InboundSignalMessage[]> {
  const result = (await call(options, 'receive', { account: options.account })) as
    | ReceivedEnvelope[]
    | undefined;

  if (!Array.isArray(result)) return [];

  const messages: InboundSignalMessage[] = [];
  for (const item of result) {
    const envelope = item.envelope;
    const body = envelope?.dataMessage?.message;
    const sender = envelope?.sourceNumber ?? envelope?.source;
    if (!envelope || !body || !sender) continue;

    const timestamp = envelope.timestamp ?? 0;
    messages.push({
      senderAddress: sender,
      body,
      receivedAt: timestamp,
      messageId: `${sender}:${timestamp}`,
    });
  }
  return messages;
}

/**
 * Whether the daemon is up AND still linked.
 *
 * Reachability alone is not health: a device whose link has been revoked from
 * the primary phone answers HTTP perfectly well and cannot send anything.
 */
export async function checkLinked(options: SignalRpcOptions): Promise<boolean> {
  const accounts = (await call(options, 'listAccounts', {})) as
    | { accounts?: { number?: string }[] }
    | { number?: string }[]
    | undefined;

  const list = Array.isArray(accounts) ? accounts : (accounts?.accounts ?? []);
  return list.some((entry) => entry?.number === options.account);
}
