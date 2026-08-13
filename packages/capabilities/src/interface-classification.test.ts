/**
 * The address predicate and the one containment function.
 *
 * The boundaries below are not decoration. RFC 6598 (`100.64.0.0/10`) used to be
 * classified as PUBLIC, deliberately, because the e2e simulator's internet edge
 * lived at `100.100.0.100` — so the suite depended on the wrong answer and no
 * green run could catch a firewall publishing a carrier address it does not own.
 * The edges of that range are exactly where a wrong mask hides.
 *
 * openspec: firewall-interface-classification §4.1, §4.2, §4.6 (design D1, D10)
 */

import { describe, expect, test } from 'bun:test';
import {
  isPubliclyRoutable,
  nonRoutableReason,
  parseIpv4,
  subnetContains,
} from './interface-classification';

describe('isPubliclyRoutable — the RFC 6598 boundary (§4.6)', () => {
  test('the address just below carrier space is publicly routable', () => {
    expect(isPubliclyRoutable('100.63.255.255')).toBe(true);
  });

  test('the first carrier address is not', () => {
    expect(isPubliclyRoutable('100.64.0.0')).toBe(false);
  });

  test('the last carrier address is not', () => {
    expect(isPubliclyRoutable('100.127.255.255')).toBe(false);
  });

  test('the address just above carrier space is publicly routable again', () => {
    expect(isPubliclyRoutable('100.128.0.0')).toBe(true);
  });

  test('the address the simulator used to call public is not', () => {
    // The literal that made this defect invisible for as long as it existed.
    expect(isPubliclyRoutable('100.100.0.100')).toBe(false);
  });
});

describe('isPubliclyRoutable — documentation ranges are routable-shaped', () => {
  test('203.0.113.1 (TEST-NET-3) is publicly routable', () => {
    // Load-bearing: the e2e simulator's public edge is this range precisely
    // because it is globally-routable-shaped unicast that is merely unallocated.
    expect(isPubliclyRoutable('203.0.113.1')).toBe(true);
  });

  test.each(['192.0.2.1', '198.51.100.1', '203.0.113.100'])('%s is publicly routable', (ip) => {
    expect(isPubliclyRoutable(ip)).toBe(true);
  });
});

describe('isPubliclyRoutable — the non-routable ranges', () => {
  test.each([
    ['10.0.0.1', 'RFC 1918 10/8'],
    ['10.255.255.254', 'RFC 1918 10/8 upper'],
    ['172.16.0.1', 'RFC 1918 172.16/12 lower'],
    ['172.31.255.254', 'RFC 1918 172.16/12 upper'],
    ['192.168.0.1', 'RFC 1918 192.168/16'],
    ['127.0.0.1', 'loopback'],
    ['169.254.1.1', 'link-local'],
    ['224.0.0.1', 'multicast'],
    ['240.0.0.1', 'reserved'],
    ['0.0.0.0', 'unspecified — the sentinel a stale record gets parked at'],
  ])('%s is NOT publicly routable (%s)', (ip) => {
    expect(isPubliclyRoutable(ip)).toBe(false);
  });

  test('the 172.16/12 boundaries are not off by one octet', () => {
    // 172.15 and 172.32 are ordinary public space; only 16-31 is private.
    expect(isPubliclyRoutable('172.15.255.255')).toBe(true);
    expect(isPubliclyRoutable('172.32.0.0')).toBe(true);
  });
});

describe('isPubliclyRoutable — malformed input is false, never a guess', () => {
  test.each(['', 'not-an-ip', '10.0.0', '10.0.0.1.5', '256.0.0.1', '10.0.0.-1', '::1'])(
    '%p is not publicly routable',
    (ip) => {
      expect(isPubliclyRoutable(ip)).toBe(false);
    },
  );

  test('the reason says it did not parse, rather than naming a range', () => {
    expect(nonRoutableReason('nonsense')).toBe('not a dotted-quad IPv4 address');
  });
});

describe('nonRoutableReason — carries WHY, so a failure can say it', () => {
  test('a carrier address names RFC 6598', () => {
    // §6.3 depends on this: "no external interface found" does not convey
    // "your uplink holds a carrier-grade NAT address".
    expect(nonRoutableReason('100.83.4.17')).toBe('carrier-grade NAT (RFC 6598)');
  });

  test('a private address names RFC 1918', () => {
    expect(nonRoutableReason('192.168.0.254')).toBe('private (RFC 1918)');
  });

  test('a routable address has no reason', () => {
    expect(nonRoutableReason('203.0.113.100')).toBeNull();
  });
});

describe('subnetContains — one implementation, and /0 works (§4.2, D10)', () => {
  test('/0 contains everything — the case the backend copy got wrong', () => {
    // `~((1 << (32 - 0)) - 1)` shifts by 32, a no-op in JS, so the old backend
    // implementation produced a mask that matched NOTHING for /0.
    expect(subnetContains('0.0.0.0/0', '8.8.8.8')).toBe(true);
    expect(subnetContains('0.0.0.0/0', '10.0.0.1')).toBe(true);
    expect(subnetContains('0.0.0.0/0', '255.255.255.255')).toBe(true);
  });

  test('/32 contains exactly one address', () => {
    expect(subnetContains('10.0.10.10/32', '10.0.10.10')).toBe(true);
    expect(subnetContains('10.0.10.10/32', '10.0.10.11')).toBe(false);
  });

  test('ordinary containment, and the edges of a /24', () => {
    expect(subnetContains('10.226.10.0/24', '10.226.10.0')).toBe(true);
    expect(subnetContains('10.226.10.0/24', '10.226.10.255')).toBe(true);
    expect(subnetContains('10.226.10.0/24', '10.226.11.0')).toBe(false);
    expect(subnetContains('10.226.10.0/24', '10.226.9.255')).toBe(false);
  });

  test('a /12 is not tested as a /16', () => {
    expect(subnetContains('172.16.0.0/12', '172.31.255.255')).toBe(true);
    expect(subnetContains('172.16.0.0/12', '172.32.0.0')).toBe(false);
  });

  test('addresses above 2^31 do not go negative', () => {
    // Bitwise ops in JS are signed 32-bit; without >>> the high ranges break.
    expect(subnetContains('240.0.0.0/4', '250.1.2.3')).toBe(true);
    expect(subnetContains('128.0.0.0/1', '200.0.0.1')).toBe(true);
  });

  test('a malformed cidr or address is false, not a throw', () => {
    expect(subnetContains('garbage', '10.0.0.1')).toBe(false);
    expect(subnetContains('10.0.0.0/33', '10.0.0.1')).toBe(false);
    expect(subnetContains('10.0.0.0/-1', '10.0.0.1')).toBe(false);
    expect(subnetContains('10.0.0.0/24', 'nope')).toBe(false);
    expect(subnetContains('10.0.0.0/abc', '10.0.0.1')).toBe(false);
  });
});

describe('parseIpv4', () => {
  test('parses the quad to an unsigned int', () => {
    expect(parseIpv4('0.0.0.0')).toBe(0);
    expect(parseIpv4('255.255.255.255')).toBe(4294967295);
    expect(parseIpv4('10.0.0.1')).toBe(167772161);
  });

  test('rejects what is not a dotted quad', () => {
    expect(parseIpv4('10.0.0')).toBeNull();
    expect(parseIpv4('256.0.0.0')).toBeNull();
    expect(parseIpv4('10.0.0.1 ')).toBe(167772161); // trimmed, deliberately
  });
});
