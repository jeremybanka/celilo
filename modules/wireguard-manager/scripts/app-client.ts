/**
 * Reading the manager app, and writing provisioning results back.
 *
 * This is hop ① of the design: a module talking to the service it deployed,
 * over HTTP with a token it minted for itself at install. Ordinary — every
 * module with a `health_check` already does it.
 *
 * WHAT THIS FILE IS ACTUALLY FOR is turning every possible failure into
 * `{ status: 'unreadable' }` rather than into an empty list. That is D6's first
 * guard, and this is the boundary where it has to be enforced: `planReconcile`
 * cannot be called with an unreadable result, so if this function ever returned
 * `{ status: 'read', active: [], tombstones: [] }` for a timeout, the type-level
 * guard downstream would be worth nothing. Every `catch` here returns
 * `unreadable`, and none of them returns an empty read.
 *
 * The shape follows `modules/namecheap/scripts/ddns-core.ts`: an injected
 * `fetch` so the whole thing is testable without a server, and no ambient
 * network access anywhere else in the module.
 */

import type { AppDevice, ClientReadResult } from './reconcile-plan';

/** Just enough of `fetch` to be swapped in a test. */
export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface AppClientDeps {
  /** e.g. `http://10.226.20.50:3000` — the app's own address, from `systems`. */
  baseUrl: string;
  /** The token this module minted for itself. Never logged. */
  token: string;
  fetch: FetchLike;
  /** Bounds a hung read; without it a reconcile can wedge a whole tick. */
  timeoutMs?: number;
}

interface RawDevice {
  id?: unknown;
  publicKey?: unknown;
  address?: unknown;
  label?: unknown;
}

/**
 * Parse one device, or reject the lot.
 *
 * A malformed entry is NOT skipped. Skipping would silently shrink the active
 * list, and a shorter active list is exactly the input D6 spends two guards
 * making harmless — no reason to manufacture one here. A response we cannot
 * fully understand is a response we did not successfully read.
 */
function parseDevice(raw: RawDevice): AppDevice | null {
  const { id, publicKey, address, label } = raw;
  if (
    typeof id !== 'string' ||
    typeof publicKey !== 'string' ||
    typeof address !== 'string' ||
    typeof label !== 'string'
  ) {
    return null;
  }
  return { id, publicKey, address, label };
}

function parseListing(body: string): ClientReadResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // An HTML error page from a proxy in front of the app lands here. It is a
    // successful HTTP response carrying no devices, which is the single most
    // dangerous thing to mistake for "nobody has a device".
    return {
      status: 'unreadable',
      reason: 'the app returned a body that is not JSON (a proxy error page?)',
    };
  }

  const listing = parsed as { active?: unknown; tombstones?: unknown };
  if (!Array.isArray(listing.active) || !Array.isArray(listing.tombstones)) {
    // Both fields must be present. A response carrying only `active` would read
    // as "no tombstones", and under D6 guard 2 that means "revoke nothing" —
    // safe, but it would hide a real contract break until someone revoked a
    // device and nothing happened.
    return {
      status: 'unreadable',
      reason: 'the app response is missing `active` or `tombstones`',
    };
  }

  const active: AppDevice[] = [];
  for (const raw of listing.active) {
    const device = parseDevice(raw as RawDevice);
    if (!device) return { status: 'unreadable', reason: 'an active device is malformed' };
    active.push(device);
  }
  const tombstones: AppDevice[] = [];
  for (const raw of listing.tombstones) {
    const device = parseDevice(raw as RawDevice);
    if (!device) return { status: 'unreadable', reason: 'a tombstoned device is malformed' };
    tombstones.push(device);
  }

  return { status: 'read', active, tombstones };
}

export function createAppClient(deps: AppClientDeps) {
  const { baseUrl, token, fetch, timeoutMs = 10_000 } = deps;

  /**
   * Strip the token out of anything we are about to report.
   *
   * Reasons surface in `celilo events` as failed deliveries — which an operator
   * reads, and pastes into an issue. Some clients put the request headers into
   * their error text, so the credential can arrive here through no fault of
   * ours and then outlive the incident in a bug report. Cheap to prevent,
   * unpleasant to discover later.
   */
  const redact = (text: string): string => (token ? text.split(token).join('[redacted]') : text);
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

  /** Never lets a rejection escape as anything but `unreadable`. */
  const readDevices = async (): Promise<ClientReadResult> => {
    let response: Awaited<ReturnType<FetchLike>>;
    try {
      response = await fetch(`${baseUrl}/api/reconcile/devices`, { headers });
    } catch (error) {
      // Connection refused, DNS failure, TLS error, timeout. Each is a
      // NON-answer, and the whole design turns on not treating it as an empty
      // fleet (celilo#626 is the standing example of the opposite).
      return {
        status: 'unreadable',
        reason: redact(
          `could not reach the manager app at ${baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      };
    }

    if (!response.ok) {
      // 401 belongs here too: a rotated token is a failure to read, not a fleet
      // that suddenly has no devices.
      return {
        status: 'unreadable',
        reason: `the manager app answered HTTP ${response.status}`,
      };
    }

    try {
      return parseListing(await response.text());
    } catch (error) {
      return {
        status: 'unreadable',
        reason: redact(
          `could not read the app's response: ${error instanceof Error ? error.message : String(error)}`,
        ),
      };
    }
  };

  /**
   * Record a device's provisioning outcome.
   *
   * Returns whether it landed rather than throwing, so one device's failure
   * does not abandon the rest of the batch (task 4.5). A 409 is expected and
   * not an error: it means the holder revoked the device while this reconcile
   * was running, and the app is correctly refusing to resurrect it.
   */
  const reportState = async (
    deviceId: string,
    state: 'provisioned' | 'failed',
    reason?: string,
  ): Promise<{ ok: boolean; detail?: string }> => {
    try {
      const response = await fetch(
        `${baseUrl}/api/reconcile/devices/${encodeURIComponent(deviceId)}/state`,
        { method: 'POST', headers, body: JSON.stringify({ state, reason }) },
      );
      if (response.status === 409) {
        return { ok: true, detail: 'revoked while this reconcile was running; left revoked' };
      }
      if (!response.ok) return { ok: false, detail: `HTTP ${response.status}` };
      return { ok: true };
    } catch (error) {
      return { ok: false, detail: redact(error instanceof Error ? error.message : String(error)) };
    }
  };

  return { readDevices, reportState, timeoutMs };
}
