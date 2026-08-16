import { describe, expect, test } from 'bun:test';
import {
  type AppDevice,
  type ClientReadResult,
  type RegisteredClient,
  contradictions,
  planReconcile,
} from './reconcile-plan';

const key = (n: number) => `${String(n).padStart(43, 'A')}=`;

function device(n: number): AppDevice {
  return { id: `dev-${n}`, publicKey: key(n), address: `10.255.255.${128 + n}`, label: `d${n}` };
}
function client(n: number): RegisteredClient {
  return { publicKey: key(n), address: `10.255.255.${128 + n}`, label: `d${n}` };
}
function read(active: AppDevice[], tombstones: AppDevice[] = []) {
  return { status: 'read' as const, active, tombstones };
}

describe('planReconcile — the ordinary cases', () => {
  test('registers what the app has and the provider does not', () => {
    const plan = planReconcile(read([device(1), device(2)]), [client(1)]);
    expect(plan.toRegister.map((d) => d.id)).toEqual(['dev-2']);
    expect(plan.toRevoke).toEqual([]);
  });

  test('revokes what the app tombstoned and the provider still carries', () => {
    const plan = planReconcile(read([device(1)], [device(2)]), [client(1), client(2)]);
    expect(plan.toRevoke.map((c) => c.publicKey)).toEqual([key(2)]);
    expect(plan.toRegister).toEqual([]);
  });

  test('a steady state changes nothing', () => {
    const plan = planReconcile(read([device(1), device(2)]), [client(1), client(2)]);
    expect(plan).toEqual({ toRegister: [], toRevoke: [], orphans: [] });
  });

  test('a tombstone the provider never had is not revoked twice', () => {
    const plan = planReconcile(read([], [device(9)]), []);
    expect(plan.toRevoke).toEqual([]);
  });
});

/**
 * GUARD 2, and the whole reason this function exists.
 *
 * Each case below is a SUCCESSFUL read of wrong data — guard 1 (the
 * discriminated union) does nothing for any of them. They are the failures that
 * a one-line `registered.filter(c => !active.has(c))` would turn into a mass
 * revocation, and celilo#626 is the standing proof that a subsystem will
 * faithfully execute a wrong answer it has every reason to believe.
 */
describe('planReconcile — absence is never a revocation', () => {
  test('an app that returns NOTHING revokes nobody', () => {
    const plan = planReconcile(read([]), [client(1), client(2), client(3)]);
    expect(plan.toRevoke).toEqual([]);
    expect(plan.orphans).toHaveLength(3);
  });

  test('a truncated page revokes nobody', () => {
    // The app has 3; only the first page came back.
    const plan = planReconcile(read([device(1)]), [client(1), client(2), client(3)]);
    expect(plan.toRevoke).toEqual([]);
    expect(plan.orphans.map((c) => c.publicKey)).toEqual([key(2), key(3)]);
  });

  test('an app restored from an old backup revokes nobody, and the devices keep working', () => {
    // Restored state knows about device 1 only; 2 and 3 were added since.
    const plan = planReconcile(read([device(1)]), [client(1), client(2), client(3)]);
    expect(plan.toRevoke).toEqual([]);
    // They surface as orphans rather than vanishing silently — an operator can
    // see the divergence, which is the point.
    expect(plan.orphans).toHaveLength(2);
  });

  test('an app serving from an empty volume revokes nobody', () => {
    const plan = planReconcile(read([], []), [client(1)]);
    expect(plan.toRevoke).toEqual([]);
    expect(plan.orphans).toEqual([client(1)]);
  });
});

/**
 * Contradictory input: the same device listed active AND tombstoned. The two
 * readings are not equally safe, so this is not a coin flip.
 */
describe('planReconcile — a device both active and tombstoned', () => {
  test('is REVOKED when the provider carries it', () => {
    const plan = planReconcile(read([device(1)], [device(1)]), [client(1)]);
    expect(plan.toRevoke.map((c) => c.publicKey)).toEqual([key(1)]);
    expect(plan.toRegister).toEqual([]);
  });

  /**
   * The case the first draft of this function got wrong. When the device is NOT
   * yet on the tunnel, `toRevoke` is empty (nothing to revoke) — so without an
   * explicit exclusion it lands in `toRegister`, and a device its holder
   * revoked gets fleet-wide reach it never had. The damage is NEW rather than
   * merely prolonged, which is what makes this the dangerous half.
   */
  test('is NOT registered when the provider does not carry it', () => {
    const plan = planReconcile(read([device(1)], [device(1)]), []);
    expect(plan.toRegister).toEqual([]);
    expect(plan.toRevoke).toEqual([]);
  });

  test('is reported, so a caller can say so rather than silently pick a side', () => {
    expect(contradictions(read([device(1), device(2)], [device(1)])).map((d) => d.id)).toEqual([
      'dev-1',
    ]);
    expect(contradictions(read([device(1)], [device(2)]))).toEqual([]);
  });
});

/**
 * GUARD 1, asserted at the type level. `planReconcile` accepts only the `read`
 * variant, so an unreadable poll cannot reach it — the mistake fails to compile
 * rather than quietly revoking a fleet. This test fails `check:modules`, which
 * is where the regression would actually be introduced.
 */
describe('planReconcile — an unreadable poll cannot reach the diff', () => {
  test('the union forces a caller to narrow', () => {
    // Returned through a function so the union is not narrowed to the literal
    // at the assignment — otherwise the `read` branch below is provably dead
    // and the compiler says so, which would make this test about my fixture
    // rather than about the guard.
    const poll = (): ClientReadResult => ({
      status: 'unreadable',
      reason: 'connect ECONNREFUSED',
    });
    const result = poll();

    // @ts-expect-error — an unreadable result is not assignable to the `read`
    // variant. Deleting this guard is what the assertion is protecting against.
    const reject = () => planReconcile(result, []);
    expect(typeof reject).toBe('function');

    if (result.status === 'read') {
      expect(planReconcile(result, []).toRevoke).toEqual([]);
    } else {
      expect(result.reason).toContain('ECONNREFUSED');
    }
  });
});
