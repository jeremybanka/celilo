import { describe, expect, test } from 'bun:test';
import { type FetchLike, createAppClient } from './app-client';

const TOKEN = 'minted-token';
const BASE = 'http://10.226.20.50:3000';

function clientWith(fetch: FetchLike) {
  return createAppClient({ baseUrl: BASE, token: TOKEN, fetch });
}

function respond(body: string, status = 200): FetchLike {
  return async () => ({ ok: status >= 200 && status < 300, status, text: async () => body });
}

const device = (id: string) => ({
  id,
  publicKey: `${'A'.repeat(43)}=`,
  address: '10.255.255.130',
  label: 'phone',
});

describe('readDevices — the happy path', () => {
  test('parses active and tombstones', async () => {
    const client = clientWith(
      respond(JSON.stringify({ active: [device('a')], tombstones: [device('b')] })),
    );
    const result = await client.readDevices();

    expect(result.status).toBe('read');
    if (result.status !== 'read') throw new Error('unreachable');
    expect(result.active.map((d) => d.id)).toEqual(['a']);
    expect(result.tombstones.map((d) => d.id)).toEqual(['b']);
  });

  test('an app with nothing registered is a READ, not an error', async () => {
    // Genuinely empty is a legitimate answer, and it must be distinguishable
    // from a failed read. Guard 2 downstream is what makes it harmless.
    const client = clientWith(respond(JSON.stringify({ active: [], tombstones: [] })));
    expect((await client.readDevices()).status).toBe('read');
  });

  test('sends the bearer token', async () => {
    let seen: Record<string, string> | undefined;
    const client = clientWith(async (_url, init) => {
      seen = init?.headers;
      return { ok: true, status: 200, text: async () => '{"active":[],"tombstones":[]}' };
    });
    await client.readDevices();
    expect(seen?.authorization).toBe(`Bearer ${TOKEN}`);
  });
});

/**
 * D6 GUARD 1, enforced at the boundary where it actually has to be.
 *
 * `planReconcile` cannot be called with an unreadable result — but that type
 * guarantee is worth nothing if THIS function ever answers a failure with
 * `{ status: 'read', active: [] }`. Every case below is a non-answer, and every
 * one must come back `unreadable`.
 */
describe('readDevices — every failure is unreadable, never an empty read', () => {
  test('a refused connection', async () => {
    const client = clientWith(async () => {
      throw new Error('connect ECONNREFUSED');
    });
    const result = await client.readDevices();
    expect(result.status).toBe('unreadable');
    if (result.status !== 'unreadable') throw new Error('unreachable');
    expect(result.reason).toContain('ECONNREFUSED');
  });

  test('a timeout', async () => {
    const client = clientWith(async () => {
      throw new Error('The operation timed out');
    });
    expect((await client.readDevices()).status).toBe('unreadable');
  });

  test('a 500 from the app', async () => {
    expect((await clientWith(respond('boom', 500)).readDevices()).status).toBe('unreadable');
  });

  /** A rotated token is a failure to read, not a fleet with no devices. */
  test('a 401', async () => {
    expect((await clientWith(respond('nope', 401)).readDevices()).status).toBe('unreadable');
  });

  /**
   * The most dangerous one: a SUCCESSFUL HTTP response carrying no devices,
   * because a proxy in front of the app answered instead of the app.
   */
  test('an HTML error page with HTTP 200', async () => {
    const result = await clientWith(respond('<html>502 Bad Gateway</html>')).readDevices();
    expect(result.status).toBe('unreadable');
    if (result.status !== 'unreadable') throw new Error('unreachable');
    expect(result.reason).toContain('not JSON');
  });

  test('a response missing `tombstones`', async () => {
    // Would otherwise read as "no tombstones" — safe under guard 2, but it
    // would hide a contract break until a revocation silently did nothing.
    const result = await clientWith(respond(JSON.stringify({ active: [] }))).readDevices();
    expect(result.status).toBe('unreadable');
  });

  test('a malformed device rejects the whole listing rather than being skipped', async () => {
    // Skipping would manufacture a SHORTER active list — precisely the input
    // D6 spends two guards making harmless. No reason to create one here.
    const result = await clientWith(
      respond(JSON.stringify({ active: [device('a'), { id: 'b' }], tombstones: [] })),
    ).readDevices();
    expect(result.status).toBe('unreadable');
  });
});

describe('reportState', () => {
  test('posts the outcome', async () => {
    let body: string | undefined;
    let url = '';
    const client = clientWith(async (u, init) => {
      url = u;
      body = init?.body;
      return { ok: true, status: 200, text: async () => '{}' };
    });

    expect(await client.reportState('dev-1', 'provisioned')).toEqual({ ok: true });
    expect(url).toBe(`${BASE}/api/reconcile/devices/dev-1/state`);
    expect(JSON.parse(body ?? '{}')).toEqual({ state: 'provisioned' });
  });

  test('carries the reason on a failure', async () => {
    let body: string | undefined;
    const client = clientWith(async (_u, init) => {
      body = init?.body;
      return { ok: true, status: 200, text: async () => '{}' };
    });
    await client.reportState('dev-1', 'failed', 'address outside pool');
    expect(JSON.parse(body ?? '{}').reason).toBe('address outside pool');
  });

  /**
   * 409 means the holder revoked the device while this reconcile was running
   * and the app refused to resurrect it. That is the app being CORRECT, so it
   * is reported as ok — treating it as an error would make a healthy race look
   * like a broken reconcile every time someone revokes at the wrong moment.
   */
  test('a 409 is success, not a failure', async () => {
    const result = await clientWith(respond('conflict', 409)).reportState('dev-1', 'provisioned');
    expect(result.ok).toBe(true);
    expect(result.detail).toContain('revoked while this reconcile was running');
  });

  test('a real failure is reported rather than thrown', async () => {
    // Returned rather than thrown so one device's failure does not abandon the
    // rest of the batch (task 4.5).
    const client = clientWith(async () => {
      throw new Error('socket hang up');
    });
    const result = await client.reportState('dev-1', 'provisioned');
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('socket hang up');
  });

  test('an id with awkward characters is encoded', async () => {
    let url = '';
    const client = clientWith(async (u) => {
      url = u;
      return { ok: true, status: 200, text: async () => '{}' };
    });
    await client.reportState('a/b?c', 'provisioned');
    expect(url).toContain('a%2Fb%3Fc');
  });
});

describe('the token never leaks into a reason', () => {
  /**
   * Some HTTP clients put request headers into their error text, so the
   * credential can arrive here through no fault of ours. Reasons surface in
   * `celilo events` as failed deliveries — read by an operator, and pasted into
   * an issue — so a token that reaches one outlives the incident.
   */
  test('a credential in the upstream error is redacted, not passed through', async () => {
    const client = clientWith(async () => {
      throw new Error(`refused for Bearer ${TOKEN}`);
    });
    const result = await client.readDevices();
    if (result.status !== 'unreadable') throw new Error('unreachable');

    expect(result.reason).not.toContain(TOKEN);
    expect(result.reason).toContain('[redacted]');
  });

  test('and the same holds for a write-back failure', async () => {
    const client = clientWith(async () => {
      throw new Error(`socket hang up (Bearer ${TOKEN})`);
    });
    const result = await client.reportState('dev-1', 'provisioned');
    expect(result.detail).not.toContain(TOKEN);
  });
});
