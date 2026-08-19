/**
 * The HTTP API.
 *
 * TWO AUDIENCES, TWO KINDS OF AUTH, and they are deliberately not
 * interchangeable:
 *
 *   /api/reconcile/*  — celilo's `reconcile_clients` hook. Bearer token, minted
 *                       by the module for itself at install. Reads every
 *                       device; writes provisioning results back.
 *   /api/me/*         — a person using the UI. Bearer ACCESS JWT, obtained by
 *                       the page's own OIDC login and verified here against the
 *                       issuer's JWKS (see auth.ts). Sees and revokes THEIR OWN
 *                       devices only.
 *
 * THE APP AUTHENTICATES ITSELF. It used to believe an `X-Forwarded-User` header
 * and require an authenticating ingress to set it — an ingress that was never
 * built, which left the header absent (nobody could sign in) and forgeable
 * (anyone who could reach the host could claim to be anyone, and by design D9
 * that is fleet-administrator access). Nothing upstream is trusted now: a
 * request carries a signature this process checks, or it is refused.
 *
 * TWO refusals, and they are different facts:
 *   401  no verifiable token — sign in.
 *   403  a verified person who is not in the enrollment group. D3: membership
 *        means fleet-wide reach, so this is the whole access-control story for
 *        the control plane rather than a convenience.
 */

import { randomUUID } from 'node:crypto';
import { type Authenticator, bearerOf } from './auth';
import { type DeviceRecord, type DeviceState, toListing, transition } from './device';
import { allocateAddress } from './pool';
import type { DeviceStore } from './store';

/** `wg pubkey` output: 44 base64 characters ending in `=`. */
const WG_PUBLIC_KEY = /^[A-Za-z0-9+/]{43}=$/;

/**
 * Where the idp sends the browser back to. Exported so the path exists in ONE
 * place: it is a route this app serves, a redirect URI `on_install` registers
 * with the idp, and a literal the page's JS builds an authorize URL from — and
 * three copies of it drift into an `invalid redirect_uri` nobody can trace.
 */
export const AUTH_CALLBACK = '/auth/callback';

/** The tunnel's public parameters, served so the browser can build a config. */
export interface TunnelParameters {
  endpoint: string;
  serverPublicKey: string;
  allowedIps: string[];
  dns?: string;
  persistentKeepalive?: number;
}

export interface ApiDeps {
  store: DeviceStore;
  /** CIDR the app allocates client addresses from (design D4). */
  clientPool: string;
  /** Shared secret the reconcile presents. Compared in constant time. */
  reconcileToken: string;
  /** Verifies a person's bearer token. Injected so tests need no idp. */
  authenticate: Authenticator;
  /** The idp group whose members may enroll (design D3). */
  adminGroup: string;
  /** Served at `/api/me/tunnel`. No secrets — all of it is public. */
  tunnel: TunnelParameters;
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

export async function handleRequest(deps: ApiDeps, req: Request): Promise<Response> {
  const { store, clientPool, reconcileToken, authenticate, adminGroup, tunnel } = deps;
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
    const identity = await authenticate(req);
    if (!identity) {
      return json(
        {
          error:
            'unauthenticated: this request carries no access token this app could verify. Sign in first.',
        },
        401,
      );
    }
    if (!identity.groups.includes(adminGroup)) {
      // Named rather than vague. Someone refused here has signed in
      // successfully and needs to know which group to ask for — and the group
      // is not a secret, it is in the module's own config.
      return json(
        {
          error: `forbidden: enrolling a device requires membership of the '${adminGroup}' group, which grants fleet-wide reach.`,
        },
        403,
      );
    }
    const person = identity.person;

    // Behind the same gate as everything else, not because these values are
    // secret but because one endpoint with different rules is one more thing to
    // reason about on a host that hands out fleet access.
    if (path === '/api/me/tunnel' && req.method === 'GET') {
      return json(tunnel);
    }

    if (path === '/api/me/devices' && req.method === 'GET') {
      // `person` comes back with the list so the page can say who it thinks you
      // are without decoding the token itself. It is display only — every
      // decision that matters was already made from the verified claims.
      return json({ person, devices: store.forPerson(person) });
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
