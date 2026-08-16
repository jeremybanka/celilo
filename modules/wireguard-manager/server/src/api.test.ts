import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { type ApiDeps, handleRequest } from './api';
import { DeviceStore } from './store';

const TOKEN = 'reconcile-token-value';
const IDENTITY = 'x-forwarded-user';
const KEY_A = `${'A'.repeat(43)}=`;
const KEY_B = `${'B'.repeat(43)}=`;

let store: DeviceStore;
let deps: ApiDeps;
let ids = 0;

beforeEach(() => {
  ids = 0;
  store = new DeviceStore(':memory:');
  deps = {
    store,
    clientPool: '10.255.255.128/25',
    reconcileToken: TOKEN,
    identityHeader: IDENTITY,
    now: () => new Date('2026-08-16T12:00:00.000Z'),
    newId: () => `dev-${++ids}`,
  };
});

afterEach(() => store.close());

/** A request from an authenticated person, as the ingress would present it. */
function asPerson(person: string, path: string, init: RequestInit = {}): Request {
  return new Request(`http://app${path}`, {
    ...init,
    headers: { [IDENTITY]: person, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

function asReconcile(path: string, init: RequestInit = {}, token = TOKEN): Request {
  return new Request(`http://app${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
}

async function addDevice(person: string, label: string, publicKey: string) {
  const res = await handleRequest(
    deps,
    asPerson(person, '/api/me/devices', {
      method: 'POST',
      body: JSON.stringify({ label, publicKey }),
    }),
  );
  return { res, body: (await res.json()) as { device?: { id: string; address: string } } };
}

describe('health', () => {
  test('needs no credential — a probe that needs one probes the credential', async () => {
    const res = await handleRequest(deps, new Request('http://app/-/health'));
    expect(res.status).toBe(200);
  });
});

describe('a person', () => {
  test('adds a device and gets an allocated address back', async () => {
    const { res, body } = await addDevice('peba', 'phone', KEY_A);
    expect(res.status).toBe(201);
    expect(body.device?.address).toBe('10.255.255.129');
  });

  test('sees only their own devices', async () => {
    await addDevice('peba', 'phone', KEY_A);
    await addDevice('someone-else', 'laptop', KEY_B);

    const res = await handleRequest(deps, asPerson('peba', '/api/me/devices'));
    const body = (await res.json()) as { devices: { label: string }[] };
    expect(body.devices.map((d) => d.label)).toEqual(['phone']);
  });

  /**
   * The identity header is believed absolutely, so its ABSENCE must be refused
   * rather than defaulted. An anonymous fallback on a surface that hands out
   * fleet-administrator access is the kind of default that gets relied on.
   */
  test('is refused entirely without the identity header', async () => {
    const res = await handleRequest(deps, new Request('http://app/api/me/devices'));
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: string }).error).toContain(IDENTITY);
  });

  test('cannot register something that is not a public key', async () => {
    // Either a bug or a PRIVATE key about to be persisted. Neither is storable.
    for (const publicKey of ['', 'nope', `${KEY_A}extra`]) {
      const { res } = await addDevice('peba', 'phone', publicKey);
      expect(res.status).toBe(400);
    }
  });

  test('needs a label', async () => {
    const { res } = await addDevice('peba', '', KEY_A);
    expect(res.status).toBe(400);
  });

  test('revokes their own device, which becomes a tombstone', async () => {
    const { body } = await addDevice('peba', 'phone', KEY_A);
    const id = body.device?.id ?? '';

    const res = await handleRequest(
      deps,
      asPerson('peba', `/api/me/devices/${id}`, { method: 'DELETE' }),
    );
    expect(res.status).toBe(200);

    const listing = (await (
      await handleRequest(deps, asReconcile('/api/reconcile/devices'))
    ).json()) as { active: unknown[]; tombstones: { id: string }[] };
    expect(listing.active).toEqual([]);
    expect(listing.tombstones.map((t) => t.id)).toEqual([id]);
  });

  /**
   * 404 rather than 403 for someone else's device. Every enrolled administrator
   * can reach this endpoint, and a 403 would confirm that an id exists.
   */
  test("cannot revoke someone else's device, and is not told it exists", async () => {
    const { body } = await addDevice('someone-else', 'laptop', KEY_B);
    const id = body.device?.id ?? '';

    const res = await handleRequest(
      deps,
      asPerson('peba', `/api/me/devices/${id}`, { method: 'DELETE' }),
    );
    expect(res.status).toBe(404);
    expect(store.get(id)?.state).toBe('pending');
  });

  test('a duplicate public key is refused', async () => {
    await addDevice('peba', 'phone', KEY_A);
    const { res } = await addDevice('peba', 'phone-again', KEY_A);
    expect(res.status).toBe(409);
  });

  test('an exhausted pool says which knob to turn', async () => {
    // /30 → two usable addresses, so the third registration has nowhere to go.
    deps = { ...deps, clientPool: '10.255.255.128/30' };
    await addDevice('peba', 'one', KEY_A);
    await addDevice('peba', 'two', KEY_B);
    const { res, body } = await addDevice('peba', 'three', `${'C'.repeat(43)}=`);
    expect(res.status).toBe(507);
    expect(JSON.stringify(body)).toContain('client_pool');
  });
});

describe('the reconcile', () => {
  test('is refused without the right token', async () => {
    for (const req of [
      new Request('http://app/api/reconcile/devices'),
      asReconcile('/api/reconcile/devices', {}, 'wrong-token-value'),
    ]) {
      expect((await handleRequest(deps, req)).status).toBe(401);
    }
  });

  test('reads active devices and tombstones as separate fields', async () => {
    await addDevice('peba', 'phone', KEY_A);
    const res = await handleRequest(deps, asReconcile('/api/reconcile/devices'));
    const body = (await res.json()) as { active: unknown[]; tombstones: unknown[] };
    expect(body.active).toHaveLength(1);
    expect(body.tombstones).toEqual([]);
  });

  test('writes a provisioning result back', async () => {
    const { body } = await addDevice('peba', 'phone', KEY_A);
    const id = body.device?.id ?? '';

    const res = await handleRequest(
      deps,
      asReconcile(`/api/reconcile/devices/${id}/state`, {
        method: 'POST',
        body: JSON.stringify({ state: 'provisioned' }),
      }),
    );
    expect(res.status).toBe(200);
    expect(store.get(id)?.state).toBe('provisioned');
  });

  test('records a failure with its reason', async () => {
    const { body } = await addDevice('peba', 'phone', KEY_A);
    const id = body.device?.id ?? '';

    await handleRequest(
      deps,
      asReconcile(`/api/reconcile/devices/${id}/state`, {
        method: 'POST',
        body: JSON.stringify({ state: 'failed', reason: 'address outside pool' }),
      }),
    );
    expect(store.get(id)?.failureReason).toBe('address outside pool');
  });

  /**
   * THE ONE THAT MATTERS. Results can arrive late or twice. A success landing
   * after the holder revoked the device must not restore it — that would hand
   * fleet-wide reach back to someone deliberately cut off, and it would look
   * like an ordinary successful write.
   */
  test('CANNOT resurrect a revoked device', async () => {
    const { body } = await addDevice('peba', 'phone', KEY_A);
    const id = body.device?.id ?? '';
    await handleRequest(deps, asPerson('peba', `/api/me/devices/${id}`, { method: 'DELETE' }));

    const res = await handleRequest(
      deps,
      asReconcile(`/api/reconcile/devices/${id}/state`, {
        method: 'POST',
        body: JSON.stringify({ state: 'provisioned' }),
      }),
    );
    expect(res.status).toBe(409);
    expect(store.get(id)?.state).toBe('revoked');
  });

  test('rejects a state it does not recognise', async () => {
    const { body } = await addDevice('peba', 'phone', KEY_A);
    const id = body.device?.id ?? '';
    const res = await handleRequest(
      deps,
      asReconcile(`/api/reconcile/devices/${id}/state`, {
        method: 'POST',
        body: JSON.stringify({ state: 'revoked' }),
      }),
    );
    // Revocation is the HOLDER's decision, not a reconcile result.
    expect(res.status).toBe(400);
  });

  test('an unknown device is 404, not a silent success', async () => {
    const res = await handleRequest(
      deps,
      asReconcile('/api/reconcile/devices/nope/state', {
        method: 'POST',
        body: JSON.stringify({ state: 'provisioned' }),
      }),
    );
    expect(res.status).toBe(404);
  });

  test('a person cannot reach the reconcile surface with their identity header', async () => {
    const res = await handleRequest(deps, asPerson('peba', '/api/reconcile/devices'));
    expect(res.status).toBe(401);
  });
});
