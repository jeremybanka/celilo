/**
 * Unit tests for celilo-mgmt's discovery parsers.
 *
 * The NETWORK parsers moved to celilo — `apps/celilo/src/services/network-discovery.ts`
 * and its tests — because networks are celilo's to define, not a module's
 * (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md).
 * The random-/24 test that guaranteed no address range is baked into celilo went
 * with them; it was always a claim about celilo rather than about this module.
 * What remains here is DNS, which is not a network.
 */

import { describe, expect, test } from 'bun:test';
import { chooseDns, parseNameservers } from './discovery';

describe('parseNameservers', () => {
  test('extracts nameserver IPs in order', () => {
    const resolv = ['# comment', 'nameserver 9.9.9.9', 'nameserver 8.8.4.4', 'search lan'].join(
      '\n',
    );
    expect(parseNameservers(resolv)).toEqual(['9.9.9.9', '8.8.4.4']);
  });

  test('returns empty for no nameservers', () => {
    expect(parseNameservers('search lan\noptions edns0')).toEqual([]);
  });
});

describe('chooseDns', () => {
  test('drops loopback stubs (systemd-resolved 127.0.0.53)', () => {
    expect(chooseDns(['127.0.0.53'])).toEqual({ primary: '1.1.1.1', fallback: '1.1.1.1' });
  });

  test('uses the first two real upstreams', () => {
    expect(chooseDns(['9.9.9.9', '8.8.4.4', '1.0.0.1'])).toEqual({
      primary: '9.9.9.9',
      fallback: '8.8.4.4',
    });
  });

  test('falls back to 1.1.1.1 for the second when only one upstream', () => {
    expect(chooseDns(['9.9.9.9'])).toEqual({ primary: '9.9.9.9', fallback: '1.1.1.1' });
  });
});
