import { describe, expect, test } from 'bun:test';
import { isInSubnet } from './subnet';

describe('isInSubnet', () => {
  // The behaviour that was already correct, kept so the fix is not a rewrite
  // nobody checked against the old contract.
  test('/24, the case that always worked', () => {
    expect(isInSubnet('10.0.10.50/24', '10.0.10.0/24')).toBe(true);
    expect(isInSubnet('10.0.10.254/24', '10.0.10.0/24')).toBe(true);
    expect(isInSubnet('10.0.11.50/24', '10.0.10.0/24')).toBe(false);
    expect(isInSubnet('192.168.1.1/24', '10.0.10.0/24')).toBe(false);
  });

  /**
   * celilo#809, direction one: a prefix LONGER than /24 used to produce false
   * positives, because only the first three octets were compared. Every address
   * in `10.255.255.0/24` read as inside `10.255.255.128/25` — including the
   * whole lower half, which is precisely the half a VPN client pool excludes.
   */
  test('a longer prefix — no false positives from the shared first three octets', () => {
    expect(isInSubnet('10.255.255.128', '10.255.255.128/25')).toBe(true);
    expect(isInSubnet('10.255.255.130', '10.255.255.128/25')).toBe(true);
    expect(isInSubnet('10.255.255.255', '10.255.255.128/25')).toBe(true);
    expect(isInSubnet('10.255.255.127', '10.255.255.128/25')).toBe(false);
    expect(isInSubnet('10.255.255.10', '10.255.255.128/25')).toBe(false);
    expect(isInSubnet('10.255.255.0', '10.255.255.128/25')).toBe(false);
  });

  /**
   * Direction two: a prefix SHORTER than /24 used to produce false negatives.
   * An address genuinely inside the range read as outside it whenever the third
   * octet differed.
   */
  test('a shorter prefix — no false negatives across octet boundaries', () => {
    expect(isInSubnet('172.16.8.1', '172.16.8.0/22')).toBe(true);
    expect(isInSubnet('172.16.9.5', '172.16.8.0/22')).toBe(true);
    expect(isInSubnet('172.16.11.254', '172.16.8.0/22')).toBe(true);
    expect(isInSubnet('172.16.12.0', '172.16.8.0/22')).toBe(false);
    expect(isInSubnet('172.16.7.255', '172.16.8.0/22')).toBe(false);
  });

  test('the extremes of the prefix range', () => {
    expect(isInSubnet('10.0.0.1', '0.0.0.0/0')).toBe(true);
    expect(isInSubnet('255.255.255.255', '0.0.0.0/0')).toBe(true);
    expect(isInSubnet('10.0.0.1', '10.0.0.1/32')).toBe(true);
    expect(isInSubnet('10.0.0.2', '10.0.0.1/32')).toBe(false);
  });

  /**
   * Above 127 the sign bit is set, and a bit-shift without `>>> 0` yields a
   * negative number — which inverts the comparison rather than merely
   * offsetting it. Home-lab ranges live at 192.168, so this is the common case,
   * not an exotic one.
   */
  test('is correct above the sign bit', () => {
    expect(isInSubnet('192.168.1.5', '192.168.1.0/24')).toBe(true);
    expect(isInSubnet('192.168.2.5', '192.168.1.0/24')).toBe(false);
    expect(isInSubnet('203.0.113.9', '203.0.113.0/25')).toBe(true);
    expect(isInSubnet('203.0.113.200', '203.0.113.0/25')).toBe(false);
  });

  test("the address's own mask is ignored — its host address is the question", () => {
    expect(isInSubnet('10.0.10.50/32', '10.0.10.0/24')).toBe(true);
    expect(isInSubnet('10.0.10.50/8', '10.0.10.0/24')).toBe(true);
    expect(isInSubnet('10.0.10.50', '10.0.10.0/24')).toBe(true);
  });

  // A predicate that answers `false` for malformed input is worse than one that
  // throws: "not in the subnet" is a plausible answer and gets acted on.
  test('throws on malformed input rather than answering', () => {
    expect(() => isInSubnet('10.0.10.1', '10.0.10.0')).toThrow(/not a CIDR/);
    expect(() => isInSubnet('10.0.10.1', '10.0.10.0/33')).toThrow(/not a CIDR/);
    expect(() => isInSubnet('10.0.10.1', '10.0.10.0/x')).toThrow(/not a CIDR/);
    expect(() => isInSubnet('nonsense', '10.0.10.0/24')).toThrow(/not an IPv4 address/);
    expect(() => isInSubnet('10.0.10', '10.0.10.0/24')).toThrow(/not an IPv4 address/);
    expect(() => isInSubnet('10.0.10.256', '10.0.10.0/24')).toThrow(/not an IPv4 address/);
    expect(() => isInSubnet('10.0.10.1e2', '10.0.10.0/24')).toThrow(/not an IPv4 address/);
  });

  /**
   * The reason this lives in `@celilo/capabilities` rather than in IPAM: celilo's
   * `parseSubnet` rejects anything smaller than a /24, which is a rule about
   * where celilo may ALLOCATE. Containment is not an allocation request, and a
   * client pool is a /25.
   */
  test('answers for subnets smaller than IPAM will allocate in', () => {
    expect(isInSubnet('10.255.255.200', '10.255.255.192/26')).toBe(true);
    expect(isInSubnet('10.255.255.191', '10.255.255.192/26')).toBe(false);
  });
});
