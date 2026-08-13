import { describe, expect, test } from 'bun:test';
import {
  buildDnatArgs,
  buildForwardArgs,
  flattenPorts,
  parseDefaultRouteIface,
  parseDnatRules,
  parseExternalInterface,
  parseInterfaceFromAddrShow,
  toCheckArgs,
  toDeleteArgs,
} from './iptables-rules';

/**
 * `isInternalIp` is DELETED, not renamed (Rule 3.9).
 *
 * It was a private copy of range logic that answered a different question from
 * the backend's classifier and disagreed with it — the `external` overload this
 * change exists to remove. Its one production caller was
 * `parseExternalInterface`, which now selects over `isPubliclyRoutable` from
 * `@celilo/capabilities`, so the cases the old table covered are asserted
 * through the caller below rather than against a deleted function.
 */

describe('flattenPorts', () => {
  test('expands single numbers and ranges', () => {
    expect(flattenPorts([22, { start: 80, end: 82 }, 443])).toEqual([22, 80, 81, 82, 443]);
  });

  test('empty array yields empty array', () => {
    expect(flattenPorts([])).toEqual([]);
  });

  test('inclusive range endpoints', () => {
    expect(flattenPorts([{ start: 10, end: 10 }])).toEqual([10]);
  });

  // The bug that motivated this validation: the TypeScript signature
  // is `PortOrRange[]` but at runtime callers (e.g. a hook reading
  // celilo config that came back as a string from the DB) might pass
  // strings, undefined, or wrong-shape objects. Old behavior: silently
  // return [] — exposeService then claimed success but no DNAT rules
  // got installed. New behavior: throw with the offending value.
  test('throws on a string port value', () => {
    // String "2222" fails the `typeof p === 'number'` check AND doesn't
    // have start/end, so it lands in the "wrong-shape" branch with the
    // generic Invalid-port-spec error. (Originally arrived because
    // celilo's config store stringified primitives — Defect 1.)
    // biome-ignore lint/suspicious/noExplicitAny: testing runtime type mismatch
    expect(() => flattenPorts(['2222' as any])).toThrow(/Invalid port spec.*"2222"/);
  });

  test('throws on undefined port value', () => {
    // biome-ignore lint/suspicious/noExplicitAny: testing runtime type mismatch
    expect(() => flattenPorts([undefined as any])).toThrow(/Invalid port spec/);
  });

  test('throws on null port value', () => {
    // biome-ignore lint/suspicious/noExplicitAny: testing runtime type mismatch
    expect(() => flattenPorts([null as any])).toThrow(/Invalid port spec/);
  });

  test('throws on non-integer port', () => {
    expect(() => flattenPorts([443.5])).toThrow(/Invalid port value.*443\.5/);
  });

  test('throws on out-of-range port (negative)', () => {
    expect(() => flattenPorts([-1])).toThrow(/Invalid port value.*-1/);
  });

  test('throws on out-of-range port (over 65535)', () => {
    expect(() => flattenPorts([70000])).toThrow(/Invalid port value.*70000/);
  });

  test('throws on port 0', () => {
    expect(() => flattenPorts([0])).toThrow(/Invalid port value.*0/);
  });

  test('throws on range with non-numeric start', () => {
    // biome-ignore lint/suspicious/noExplicitAny: testing runtime type mismatch
    expect(() => flattenPorts([{ start: 'a' as any, end: 10 }])).toThrow(
      /Invalid port range\.start/,
    );
  });

  test('throws on inverted range (start > end)', () => {
    expect(() => flattenPorts([{ start: 100, end: 50 }])).toThrow(/start 100 > end 50/);
  });

  test('throws on wrong-shape object', () => {
    // biome-ignore lint/suspicious/noExplicitAny: testing runtime type mismatch
    expect(() => flattenPorts([{ from: 10, to: 20 } as any])).toThrow(/Invalid port spec/);
  });
});

describe('parseExternalInterface', () => {
  test('picks first non-internal interface', () => {
    const output = [
      '1: lo    inet 127.0.0.1/8 scope global lo',
      '2: eth0  inet 192.168.0.1/24 scope global eth0',
      '3: eth1  inet 203.0.113.5/24 scope global eth1',
    ].join('\n');

    expect(parseExternalInterface(output)).toEqual({ name: 'eth1', ip: '203.0.113.5' });
  });

  test('returns null when only internal interfaces present', () => {
    const output = [
      '1: lo    inet 127.0.0.1/8 scope global lo',
      '2: eth0  inet 192.168.0.1/24 scope global eth0',
    ].join('\n');

    expect(parseExternalInterface(output)).toBeNull();
  });

  test('skips non-inet lines', () => {
    const output = [
      '1: lo inet6 ::1/128 scope host',
      '2: eth0 inet 203.0.113.5/24 scope global',
    ].join('\n');
    expect(parseExternalInterface(output)?.ip).toBe('203.0.113.5');
  });

  /**
   * The range table the deleted `isInternalIp` used to own, asserted through
   * the only thing that ever called it.
   */
  function edgeOf(ip: string) {
    return parseExternalInterface(`1: eth0 inet ${ip}/24 scope global eth0`);
  }

  test.each([
    // Private by RFC, not by celilo's zone layout. 10.0.120.x is celilo's own
    // control plane: the firewall used to choose it as the WAN edge and publish
    // an RFC1918 address into public DNS, because the old list enumerated the
    // EXPECTED zone prefixes and treated anything else private as public.
    '192.168.1.5',
    '10.0.10.3',
    '10.0.40.3',
    '10.0.120.1',
    '172.16.0.1',
    '172.31.255.254',
    '127.0.0.1',
    '169.254.1.1',
  ])('%s is never selected as the external edge', (ip) => {
    expect(edgeOf(ip)).toBeNull();
  });

  test.each(['1.2.3.4', '172.32.0.1', '203.0.113.5', '203.0.113.100'])(
    '%s IS a valid external edge',
    (ip) => {
      // Public edges must stay public, or the firewall loses its WAN. 172.32.0.1
      // is just outside 172.16/12 and 203.0.113.x is TEST-NET-3.
      expect(edgeOf(ip)?.ip).toBe(ip);
    },
  );

  /**
   * THE BEHAVIOUR CHANGE, stated as its own test.
   *
   * `isInternalIp` returned false for RFC 6598, deliberately — its comment said
   * so — because the e2e simulator's internet edge lived at 100.100.0.100. So a
   * carrier address was selected as the WAN edge, `exposeService` returned it,
   * and the DNS registrar published an address belonging to the carrier and
   * shared with other subscribers. Every in-fleet check stayed green because
   * split-horizon DNS answers the internal view. That is #626's shape.
   */
  test('a carrier-grade NAT address is NEVER the external edge', () => {
    expect(edgeOf('100.83.4.17')).toBeNull();
    expect(edgeOf('100.64.0.0')).toBeNull();
    expect(edgeOf('100.127.255.255')).toBeNull();
    // Just outside RFC 6598, so still a real edge.
    expect(edgeOf('100.63.255.255')?.ip).toBe('100.63.255.255');
    expect(edgeOf('100.128.0.0')?.ip).toBe('100.128.0.0');
  });

  test('a carrier address is skipped in favour of a real public leg', () => {
    const output = [
      '1: eth0 inet 10.0.10.1/24 scope global eth0',
      '2: eth1 inet 100.83.4.17/24 scope global eth1',
      '3: eth2 inet 203.0.113.100/24 scope global eth2',
    ].join('\n');
    expect(parseExternalInterface(output)).toEqual({ name: 'eth2', ip: '203.0.113.100' });
  });
});

describe('buildDnatArgs', () => {
  test('default form uses NAT IP as destination', () => {
    expect(
      buildDnatArgs({
        natIp: '192.168.0.253',
        protocol: 'TCP',
        port: 443,
        destIp: '10.0.10.10',
      }),
    ).toBe(
      '-t nat -A PREROUTING -d 192.168.0.253 -p tcp --dport 443 -j DNAT --to-destination 10.0.10.10:443',
    );
  });

  test('direct-external form includes -i interface and external IP', () => {
    expect(
      buildDnatArgs({
        natIp: '',
        externalIface: 'eth1',
        externalIp: '203.0.113.5',
        protocol: 'TCP',
        port: 80,
        destIp: '10.0.10.10',
      }),
    ).toBe(
      '-t nat -A PREROUTING -i eth1 -d 203.0.113.5 -p tcp --dport 80 -j DNAT --to-destination 10.0.10.10:80',
    );
  });

  test('UDP protocol lowercases', () => {
    const args = buildDnatArgs({
      natIp: '192.168.0.1',
      protocol: 'UDP',
      port: 51820,
      destIp: '10.0.10.10',
    });

    expect(args).toContain('-p udp');
  });

  test('destPort defaults to port when omitted', () => {
    const args = buildDnatArgs({
      natIp: '10.0.0.1',
      protocol: 'TCP',
      port: 2222,
      destIp: '10.0.10.10',
    });
    expect(args).toContain('--to-destination 10.0.10.10:2222');
  });
});

describe('buildForwardArgs', () => {
  test('builds an ACCEPT rule in the FORWARD chain', () => {
    expect(buildForwardArgs({ protocol: 'TCP', port: 443, destIp: '10.0.10.10' })).toBe(
      '-A FORWARD -d 10.0.10.10 -p tcp --dport 443 -j ACCEPT',
    );
  });
});

describe('toCheckArgs / toDeleteArgs', () => {
  test('converts -A to -C / -D', () => {
    const add = buildForwardArgs({ protocol: 'TCP', port: 80, destIp: '10.0.10.10' });
    expect(toCheckArgs(add)).toBe('-C FORWARD -d 10.0.10.10 -p tcp --dport 80 -j ACCEPT');
    expect(toDeleteArgs(add)).toBe('-D FORWARD -d 10.0.10.10 -p tcp --dport 80 -j ACCEPT');
  });
});

describe('parseDnatRules', () => {
  test('parses standard iptables -L output', () => {
    const output = [
      'Chain PREROUTING (policy ACCEPT)',
      'num  target     prot opt source    destination',
      '1    DNAT       tcp  --  0.0.0.0/0 192.168.0.253 tcp dpt:80 to:10.0.10.10:80',
      '2    DNAT       tcp  --  0.0.0.0/0 192.168.0.253 tcp dpt:443 to:10.0.10.10:443',
    ].join('\n');

    const rules = parseDnatRules(output);

    expect(rules).toHaveLength(2);
    expect(rules[0]).toEqual({
      externalPort: 80,
      internalIp: '10.0.10.10',
      internalPort: 80,
      protocol: 'TCP',
      description: 'DNAT 192.168.0.253:80 → 10.0.10.10:80',
    });
    expect(rules[1].externalPort).toBe(443);
  });

  test('returns empty when no DNAT rules present', () => {
    expect(parseDnatRules('Chain PREROUTING\nnum target\n')).toEqual([]);
  });
});

describe('parseInterfaceFromAddrShow', () => {
  test('extracts interface name from first line', () => {
    expect(parseInterfaceFromAddrShow('2: eth0    inet 192.168.0.1/24 scope global eth0')).toBe(
      'eth0',
    );
  });

  test('returns null on empty output', () => {
    expect(parseInterfaceFromAddrShow('')).toBeNull();
  });
});

describe('parseDefaultRouteIface', () => {
  test('extracts the egress device from a default route', () => {
    expect(parseDefaultRouteIface('default via 10.0.20.1 dev eth0 proto static')).toBe('eth0');
  });
  test('returns null when there is no default route (empty output)', () => {
    expect(parseDefaultRouteIface('')).toBeNull();
  });
});
