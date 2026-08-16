/**
 * The HTTP API.
 *
 * TWO AUDIENCES, TWO KINDS OF AUTH, and they are deliberately not
 * interchangeable:
 *
 *   /api/reconcile/*  — celilo's `reconcile_clients` hook. Bearer token, minted
 *                       by the module for itself at install. Reads every
 *                       device; writes provisioning results back.
 *   /api/me/*         — a person using the UI. Identified by the ingress, which
 *                       authenticates against the idp and passes the result in a
 *                       header. Sees and revokes THEIR OWN devices only.
 *
 * ⚠️ THE IDENTITY HEADER IS ONLY AS TRUSTWORTHY AS THE INGRESS. `X-Forwarded-User`
 * (or whatever `identityHeader` names) is believed absolutely, so the ingress
 * MUST authenticate the request and MUST strip any client-supplied copy of that
 * header before proxying. If this app is ever reachable without that proxy in
 * front, anyone can set the header and become anyone — and by design D9 that is
 * fleet-administrator access. The module's deploy is what guarantees the
 * topology; this file cannot check it, so it says so here instead of pretending.
 *
 * Every request is refused when the header is absent. There is no anonymous
 * mode and no "default user" — an unauthenticated fallback on a surface that
 * hands out fleet access is the kind of default that survives long enough to be
 * relied on.
 */

import { randomUUID } from 'node:crypto';
import { type DeviceRecord, type DeviceState, toListing, transition } from './device';
import { allocateAddress } from './pool';
import type { DeviceStore } from './store';

/** `wg pubkey` output: 44 base64 characters ending in `=`. */
const WG_PUBLIC_KEY = /^[A-Za-z0-9+/]{43}=$/;

export interface ApiDeps {
  store: DeviceStore;
  /** CIDR the app allocates client addresses from (design D4). */
  clientPool: string;
  /** Shared secret the reconcile presents. Compared in constant time. */
  reconcileToken: string;
  /** Header the ingress puts the authenticated person's identifier in. */
  identityHeader: string;
  /** Injected so tests are deterministic. */
  now?: () => Date;
  newId?: () => string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Constant-time comparison, so a token cannot be recovered a byte at a time by
 * timing the response. Length is compared first and leaks only the length.
 */
function secretsMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function bearerOf(req: Request): string | null {
  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1] : null;
}

export async function handleRequest(deps: ApiDeps, req: Request): Promise<Response> {
  const { store, clientPool, reconcileToken, identityHeader } = deps;
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => randomUUID());
  const url = new URL(req.url);
  const path = url.pathname;

  // Unauthenticated on purpose: a health probe that needs a credential is a
  // health probe that reports the credential's health.
  if (path === '/-/health') return json({ ok: true });

  // ── the reconcile ───────────────────────────────────────────────────────
  if (path.startsWith('/api/reconcile/')) {
    const token = bearerOf(req);
    if (!token || !secretsMatch(token, reconcileToken)) {
      return json({ error: 'unauthorized' }, 401);
    }

    if (path === '/api/reconcile/devices' && req.method === 'GET') {
      // Active AND tombstones, as separate fields. The consumer revokes what is
      // tombstoned and never what is missing (design D6, guard 2).
      return json(toListing(store.all()));
    }

    const stateMatch = /^\/api\/reconcile\/devices\/([^/]+)\/state$/.exec(path);
    if (stateMatch && req.method === 'POST') {
      const device = store.get(decodeURIComponent(stateMatch[1]));
      if (!device) return json({ error: 'no such device' }, 404);

      const body = (await req.json().catch(() => null)) as {
        state?: string;
        reason?: string;
      } | null;
      if (body?.state !== 'provisioned' && body?.state !== 'failed') {
        return json({ error: 'state must be "provisioned" or "failed"' }, 400);
      }

      try {
        store.update(
          transition(device, body.state as DeviceState, {
            reason: body.reason,
            at: now().toISOString(),
          }),
        );
      } catch (error) {
        // A result arriving after the holder revoked the device is REFUSED, not
        // applied — see `transition`. 409 rather than 500: the write is
        // well-formed, it is the world that moved on.
        return json({ error: error instanceof Error ? error.message : String(error) }, 409);
      }
      return json({ ok: true });
    }

    return json({ error: 'not found' }, 404);
  }

  // ── a person ────────────────────────────────────────────────────────────
  if (path.startsWith('/api/me/')) {
    const person = req.headers.get(identityHeader);
    if (!person) {
      return json(
        {
          error: `unauthenticated: no ${identityHeader} header. This service must be reached through the ingress that authenticates you.`,
        },
        401,
      );
    }

    if (path === '/api/me/devices' && req.method === 'GET') {
      return json({ devices: store.forPerson(person) });
    }

    if (path === '/api/me/devices' && req.method === 'POST') {
      const body = (await req.json().catch(() => null)) as {
        label?: string;
        publicKey?: string;
      } | null;

      if (!body?.label) return json({ error: 'label is required' }, 400);
      if (!body.publicKey || !WG_PUBLIC_KEY.test(body.publicKey)) {
        // The browser generates the keypair and sends only the public half. A
        // value that is not a public key is either a bug or a private key about
        // to be persisted, and neither should be stored.
        return json(
          {
            error: 'publicKey must be a WireGuard public key (44 base64 characters ending in "=")',
          },
          400,
        );
      }

      let address: string;
      try {
        address = allocateAddress(clientPool, store.takenAddresses());
      } catch (error) {
        // An exhausted pool is an operator problem, not the user's fault, and
        // the message says which knob to turn.
        return json({ error: error instanceof Error ? error.message : String(error) }, 507);
      }

      const record: DeviceRecord = {
        id: newId(),
        person,
        label: body.label,
        publicKey: body.publicKey,
        address,
        state: 'pending',
        createdAt: now().toISOString(),
      };

      try {
        store.insert(record);
      } catch {
        // The UNIQUE constraints. Two requests can each allocate before either
        // inserts, so this is the check that actually holds.
        return json({ error: 'that key or address is already registered' }, 409);
      }
      return json({ device: record }, 201);
    }

    const revokeMatch = /^\/api\/me\/devices\/([^/]+)$/.exec(path);
    if (revokeMatch && req.method === 'DELETE') {
      const device = store.get(decodeURIComponent(revokeMatch[1]));
      // 404 rather than 403 for someone else's device: telling a caller that an
      // id exists but is not theirs confirms the id, and this endpoint is
      // reachable by every enrolled administrator.
      if (!device || device.person !== person) return json({ error: 'no such device' }, 404);

      store.update(transition(device, 'revoked', { at: now().toISOString() }));
      return json({ ok: true });
    }

    return json({ error: 'not found' }, 404);
  }

  return json({ error: 'not found' }, 404);
}
