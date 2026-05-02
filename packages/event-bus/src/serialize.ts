/**
 * JSON encode/decode helpers for event payloads. Centralised so we
 * have one place to evolve (e.g. add structured-clone or BigInt
 * support) without touching emit/subscribe.
 */

export function encodePayload(payload: unknown): string | null {
  if (payload === undefined) return null;
  return JSON.stringify(payload);
}

export function decodePayload<T = unknown>(raw: string | null): T {
  if (raw === null) return undefined as T;
  return JSON.parse(raw) as T;
}

export function serializeError(err: unknown): string {
  if (err instanceof Error) {
    return JSON.stringify({
      name: err.name,
      message: err.message,
      stack: err.stack,
    });
  }
  try {
    return JSON.stringify({ message: String(err), value: err });
  } catch {
    return JSON.stringify({ message: String(err) });
  }
}
