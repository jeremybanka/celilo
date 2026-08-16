import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { DeviceRecord } from './device';
import { toListing, transition } from './device';
import { DeviceStore } from './store';

let store: DeviceStore;

beforeEach(() => {
  // `:memory:` keeps every test isolated with no temp files to clean up.
  store = new DeviceStore(':memory:');
});

afterEach(() => {
  store.close();
});

let counter = 0;
function device(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  counter += 1;
  return {
    id: `dev-${counter}`,
    person: 'peba',
    label: 'phone',
    // Distinct by default so the UNIQUE constraints only fire when a test means them to.
    publicKey: `${String(counter).padStart(43, 'A')}=`,
    address: `10.255.255.${128 + counter}`,
    state: 'pending',
    createdAt: `2026-08-16T12:00:${String(counter).padStart(2, '0')}.000Z`,
    ...overrides,
  };
}

describe('DeviceStore', () => {
  test('round-trips a device', () => {
    const d = device();
    store.insert(d);
    expect(store.get(d.id)).toEqual(d);
  });

  test('an absent id is undefined, not a throw', () => {
    expect(store.get('nope')).toBeUndefined();
  });

  /**
   * Two devices sharing a key or an address is not a configuration WireGuard can
   * route. Two concurrent requests can each check-then-insert and both pass the
   * check, so the database is the only place this can actually be enforced.
   */
  test('refuses a duplicate public key or address', () => {
    const first = device();
    store.insert(first);
    expect(() => store.insert(device({ publicKey: first.publicKey }))).toThrow();
    expect(() => store.insert(device({ address: first.address }))).toThrow();
  });

  test('scopes to a person', () => {
    store.insert(device({ person: 'peba' }));
    store.insert(device({ person: 'someone-else' }));
    expect(store.forPerson('peba').map((d) => d.person)).toEqual(['peba']);
  });

  /**
   * A tombstoned address must NOT be reissued. The provider may still carry the
   * revoked key until the next reconcile, so handing the address to someone new
   * would give the new holder a peer that cannot connect and leave the old one a
   * route that still works.
   */
  test('taken addresses include tombstoned ones', () => {
    const live = device();
    const dead = device({ state: 'revoked', revokedAt: '2026-08-16T13:00:00.000Z' });
    store.insert(live);
    store.insert(dead);
    expect(store.takenAddresses().sort()).toEqual([live.address, dead.address].sort());
  });

  test('persists a transition, including clearing a failure reason', () => {
    const d = device({ state: 'failed', failureReason: 'provider unreachable' });
    store.insert(d);
    store.update(transition(d, 'provisioned', { at: '2026-08-16T13:00:00.000Z' }));

    const reloaded = store.get(d.id);
    expect(reloaded?.state).toBe('provisioned');
    // `undefined`, not `null` — a null would render as an empty reason in the UI.
    expect(reloaded?.failureReason).toBeUndefined();
  });

  test('a revoked device survives reload as a tombstone', () => {
    const d = device();
    store.insert(d);
    store.update(transition(d, 'revoked', { at: '2026-08-16T13:00:00.000Z' }));

    const listing = toListing(store.all());
    expect(listing.active).toEqual([]);
    expect(listing.tombstones.map((t) => t.id)).toEqual([d.id]);
    expect(listing.tombstones[0].revokedAt).toBe('2026-08-16T13:00:00.000Z');
  });

  test('all() returns tombstones too — absence must never mean revoked', () => {
    store.insert(device({ state: 'revoked', revokedAt: '2026-08-16T13:00:00.000Z' }));
    expect(store.all()).toHaveLength(1);
  });
});
