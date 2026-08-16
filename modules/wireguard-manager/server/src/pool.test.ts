import { describe, expect, test } from 'bun:test';
import { allocateAddress, isInPool, poolBounds } from './pool';

describe('poolBounds', () => {
  test('excludes network and broadcast on an ordinary prefix', () => {
    expect(poolBounds('10.255.255.128/25')).toEqual({
      first: ((10 << 24) | (255 << 16) | (255 << 8) | 129) >>> 0,
      last: ((10 << 24) | (255 << 16) | (255 << 8) | 254) >>> 0,
    });
  });

  /**
   * A /31 and a /32 have no broadcast address. Excluding one leaves nothing
   * allocatable, which surfaces as "pool is full" on a pool that is merely
   * small — a misleading error about a legitimate configuration.
   */
  test('a /32 and a /31 keep every address', () => {
    const single = poolBounds('10.255.255.130/32');
    expect(single.first).toBe(single.last);
    const pair = poolBounds('10.255.255.130/31');
    expect(pair.last - pair.first).toBe(1);
  });

  test('masks a pool whose network address was written sloppily', () => {
    // `10.255.255.200/25` names the .128 network; an operator who writes a host
    // address should get the range they meant, not one shifted by 72.
    expect(poolBounds('10.255.255.200/25')).toEqual(poolBounds('10.255.255.128/25'));
  });

  test('rejects a non-CIDR rather than allocating from nowhere', () => {
    expect(() => poolBounds('10.255.255.128')).toThrow(/not a CIDR/);
    expect(() => poolBounds('10.255.255.128/33')).toThrow(/not a CIDR/);
  });
});

describe('allocateAddress', () => {
  const POOL = '10.255.255.128/25';

  test('hands out the first usable address of an empty pool', () => {
    expect(allocateAddress(POOL, [])).toBe('10.255.255.129');
  });

  test('skips what is already taken', () => {
    expect(allocateAddress(POOL, ['10.255.255.129', '10.255.255.130'])).toBe('10.255.255.131');
  });

  /**
   * Lowest-free rather than highest-plus-one. Otherwise a pool that has churned
   * through revocations creeps toward exhaustion while most of it sits unused,
   * and the failure arrives long after the cause.
   */
  test('reuses a freed address rather than creeping upward', () => {
    const taken = ['10.255.255.129', '10.255.255.131'];
    expect(allocateAddress(POOL, taken)).toBe('10.255.255.130');
  });

  test('ignores addresses outside the pool instead of tripping over them', () => {
    // An operator-declared peer lives in the static half and can never collide.
    expect(allocateAddress(POOL, ['10.255.255.10', 'not-an-address'])).toBe('10.255.255.129');
  });

  test('the address it hands out is inside the pool it was asked about', () => {
    // The property that matters: whatever the arithmetic does, the result is
    // registrable. `registerClient` rejects anything outside the pool, so an
    // off-by-one here would surface as a rejected registration after the user
    // already holds the config.
    let taken: string[] = [];
    for (let i = 0; i < 20; i++) {
      const address = allocateAddress(POOL, taken);
      expect(isInPool(address, POOL)).toBe(true);
      taken = [...taken, address];
    }
    expect(new Set(taken).size).toBe(20);
  });

  test('a full pool fails loudly, naming the range and how to widen it', () => {
    // /30 → two usable addresses.
    const tiny = '10.255.255.128/30';
    const taken = ['10.255.255.129', '10.255.255.130'];
    expect(() => allocateAddress(tiny, taken)).toThrow(/is full/);
    expect(() => allocateAddress(tiny, taken)).toThrow(/client_pool/);
  });
});

describe('isInPool', () => {
  test('is exact at both edges', () => {
    expect(isInPool('10.255.255.129', '10.255.255.128/25')).toBe(true);
    expect(isInPool('10.255.255.254', '10.255.255.128/25')).toBe(true);
    // Network and broadcast are in the CIDR but not allocatable from it.
    expect(isInPool('10.255.255.128', '10.255.255.128/25')).toBe(false);
    expect(isInPool('10.255.255.255', '10.255.255.128/25')).toBe(false);
    expect(isInPool('10.255.255.127', '10.255.255.128/25')).toBe(false);
  });

  test('a malformed address is not in any pool, and does not throw', () => {
    expect(isInPool('nonsense', '10.255.255.128/25')).toBe(false);
  });
});
