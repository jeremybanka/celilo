import { describe, expect, test } from 'bun:test';
import {
  type DeviceRecord,
  InvalidTransitionError,
  isActive,
  toListing,
  transition,
} from './device';

function device(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    id: 'dev-1',
    person: 'peba',
    label: 'phone',
    publicKey: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=',
    address: '10.255.255.130',
    state: 'pending',
    createdAt: '2026-08-16T12:00:00.000Z',
    ...overrides,
  };
}

const AT = '2026-08-16T13:00:00.000Z';

describe('toListing', () => {
  test('separates what to register from what to revoke', () => {
    const listing = toListing([
      device({ id: 'a', state: 'pending' }),
      device({ id: 'b', state: 'provisioned' }),
      device({ id: 'c', state: 'revoked', revokedAt: AT }),
      device({ id: 'd', state: 'failed', failureReason: 'pool full' }),
    ]);

    expect(listing.active.map((d) => d.id)).toEqual(['a', 'b']);
    expect(listing.tombstones.map((d) => d.id)).toEqual(['c']);
  });

  /**
   * design D6, guard 2 — the property the whole reconcile rests on.
   *
   * A revoked device appears in `tombstones`; it is never merely ABSENT from
   * `active`. That is what lets the consumer revoke only what is tombstoned, so
   * a truncated list, a half-migrated database, or an app restored from an old
   * backup cannot be read as "revoke everyone".
   */
  test('a revoked device is REPORTED, never merely missing', () => {
    const revoked = device({ id: 'gone', state: 'revoked', revokedAt: AT });
    const listing = toListing([revoked]);

    expect(listing.active).toEqual([]);
    expect(listing.tombstones.map((d) => d.id)).toEqual(['gone']);
  });

  test('a failed device is neither registered nor revoked', () => {
    // The tunnel never accepted it, so there is nothing to add and nothing to
    // take away. Reporting it as a tombstone would ask the provider to revoke a
    // registration that does not exist.
    const listing = toListing([device({ state: 'failed', failureReason: 'rejected' })]);
    expect(listing.active).toEqual([]);
    expect(listing.tombstones).toEqual([]);
  });

  test('an empty device set produces empty lists, not an error', () => {
    expect(toListing([])).toEqual({ active: [], tombstones: [] });
  });
});

describe('isActive', () => {
  test('pending counts as active — the tunnel should carry it', () => {
    // The config is already downloadable, so the peer must be registered for it
    // to work. Treating pending as inactive would make every new device wait a
    // full reconcile cycle before it could be registered at all.
    expect(isActive(device({ state: 'pending' }))).toBe(true);
    expect(isActive(device({ state: 'provisioned' }))).toBe(true);
    expect(isActive(device({ state: 'revoked' }))).toBe(false);
    expect(isActive(device({ state: 'failed' }))).toBe(false);
  });
});

describe('transition', () => {
  test('pending → provisioned when the reconcile lands', () => {
    const next = transition(device(), 'provisioned', { at: AT });
    expect(next.state).toBe('provisioned');
  });

  test('pending → failed carries the reason', () => {
    const next = transition(device(), 'failed', { reason: 'address outside pool', at: AT });
    expect(next.state).toBe('failed');
    expect(next.failureReason).toBe('address outside pool');
  });

  test('refuses to mark failed without a reason', () => {
    // "Failed" with no explanation tells the holder nothing they can act on.
    expect(() => transition(device(), 'failed', { at: AT })).toThrow(InvalidTransitionError);
  });

  test('revoking records when, and clears any stale failure reason', () => {
    const failed = device({ state: 'failed', failureReason: 'transient' });
    const next = transition(failed, 'revoked', { at: AT });
    expect(next.state).toBe('revoked');
    expect(next.revokedAt).toBe(AT);
    expect(next.failureReason).toBeUndefined();
  });

  /**
   * THE ONE THAT MATTERS. The reconcile writes results back per device, and
   * those writes can arrive late or twice. If a success landing after a
   * revocation could flip the device back to provisioned, someone deliberately
   * cut off would silently regain reach into every managed zone — and it would
   * look like an ordinary successful write.
   */
  test('revoked is TERMINAL — a late reconcile result cannot restore access', () => {
    const revoked = device({ state: 'revoked', revokedAt: AT });
    for (const to of ['provisioned', 'pending', 'failed'] as const) {
      expect(() => transition(revoked, to, { reason: 'x', at: AT })).toThrow(
        InvalidTransitionError,
      );
    }
  });

  test('a failed device can recover — a transient rejection should not strand it', () => {
    const failed = device({ state: 'failed', failureReason: 'provider unreachable' });
    const next = transition(failed, 'provisioned', { at: AT });
    expect(next.state).toBe('provisioned');
    expect(next.failureReason).toBeUndefined();
  });

  test('nothing goes back to pending', () => {
    expect(() => transition(device({ state: 'provisioned' }), 'pending', { at: AT })).toThrow(
      InvalidTransitionError,
    );
  });

  test('a no-op transition is a no-op, not an error', () => {
    // The reconcile re-sends results it has already applied; that must be cheap
    // and silent rather than an error the operator has to interpret.
    const provisioned = device({ state: 'provisioned' });
    expect(transition(provisioned, 'provisioned', { at: AT })).toBe(provisioned);
    const revoked = device({ state: 'revoked', revokedAt: AT });
    expect(transition(revoked, 'revoked', { at: AT })).toBe(revoked);
  });

  test('does not mutate the record it was given', () => {
    const original = device();
    transition(original, 'provisioned', { at: AT });
    expect(original.state).toBe('pending');
  });
});
