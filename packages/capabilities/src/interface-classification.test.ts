/**
 * The address predicate and the one containment function.
 *
 * A carrier address is an ERROR on a celilo-managed firewall rather than
 * something to route around (design D2, amended) — so this file only has to
 * establish that the predicate says false. The blocking finding lives with the
 * converge.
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
  type InterfaceAddress,
  type InterfaceClassification,
  type ZoneDeclaration,
  classifyInterfaces,
  defaultRouteFinding,
  externalEdge,
  isPubliclyRoutable,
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

/**
 * The five-leg firewall from the proposal's opening example.
 *
 * This is the shape that motivated the whole change, and it is reproducible in
 * the e2e suite today: `caddy-direct-internet` prints four interfaces labelled
 * `(external)`, three of them RFC1918, because `detectZoneFromIp` answers
 * `external` when it means "no idea".
 */
const FIVE_LEGS: InterfaceAddress[] = [
  { name: 'eth0', ip: '10.226.20.1' }, // app gateway
  { name: 'eth1', ip: '10.226.10.1' }, // dmz gateway
  { name: 'eth2', ip: '10.226.1.254' }, // internal gateway — the management leg
  { name: 'eth3', ip: '10.226.30.1' }, // secure gateway
  { name: 'wg0', ip: '10.255.255.1' }, // the admin VPN, network undeclared
];

const THREE_DECLARED: ZoneDeclaration[] = [
  { zone: 'app', subnet: '10.226.20.0/24' },
  { zone: 'dmz', subnet: '10.226.10.0/24' },
  { zone: 'internal', subnet: '10.226.1.0/24' },
];

function roleOf(cs: InterfaceClassification[], name: string) {
  const c = cs.find((x) => x.name === name);
  if (!c) throw new Error(`no classification for ${name}`);
  return c.zone ? `zone:${c.zone}` : c.role;
}

describe('classifyInterfaces — the case that motivated this (§4.7)', () => {
  const result = classifyInterfaces(FIVE_LEGS, THREE_DECLARED);

  test('NOT ONE of the five RFC1918 legs is external', () => {
    // The defect, stated as an assertion. Before this change `detectZoneFromIp`
    // returned `external` for every one of these.
    expect(result.filter((c) => c.role === 'external')).toEqual([]);
  });

  test('the three declared legs resolve to their zones', () => {
    expect(roleOf(result, 'eth0')).toBe('zone:app');
    expect(roleOf(result, 'eth1')).toBe('zone:dmz');
    expect(roleOf(result, 'eth2')).toBe('zone:internal');
  });

  test('the two undeclared legs are alien — unaccounted for, and spelled that way', () => {
    // secure is a real segment nobody declared; wg0 is the admin tunnel whose
    // network the wireguard module has not written yet (§9's ordering rule).
    expect(roleOf(result, 'eth3')).toBe('alien');
    expect(roleOf(result, 'wg0')).toBe('alien');
  });

  test('the management leg is NOT special-cased', () => {
    // Amended design: there is no self-acknowledgement. eth2 is `zone:internal`
    // because it was DECLARED, not because celilo depends on it. Undeclare it
    // and it is alien, which is exactly what onboarding refuses on.
    const undeclared = classifyInterfaces(
      FIVE_LEGS,
      THREE_DECLARED.filter((z) => z.zone !== 'internal'),
    );
    expect(roleOf(undeclared, 'eth2')).toBe('alien');
  });

  test('declaring the remaining zones accounts for everything', () => {
    const all = classifyInterfaces(FIVE_LEGS, [
      ...THREE_DECLARED,
      { zone: 'secure', subnet: '10.226.30.0/24' },
      { zone: 'control-plane-vpn', subnet: '10.255.255.0/24' },
    ]);
    expect(all.every((c) => c.role === 'zone')).toBe(true);
  });
});

describe('classifyInterfaces — external is a residual, not a subnet match', () => {
  test('a public address no zone claimed is external', () => {
    const cs = classifyInterfaces([{ name: 'eth3', ip: '203.0.113.100' }], THREE_DECLARED);
    expect(roleOf(cs, 'eth3')).toBe('external');
  });

  test('a declared zone wins over routability', () => {
    // If an operator genuinely declares a zone containing public space, that
    // declaration is the answer. `zone` is step 1 for a reason.
    const cs = classifyInterfaces(
      [{ name: 'eth3', ip: '203.0.113.100' }],
      [{ zone: 'dmz', subnet: '203.0.113.0/24' }],
    );
    expect(roleOf(cs, 'eth3')).toBe('zone:dmz');
  });

  test('a carrier address is never external — it is alien, and §6 refuses on it', () => {
    const cs = classifyInterfaces([{ name: 'eth3', ip: '100.83.4.17' }], THREE_DECLARED);
    expect(roleOf(cs, 'eth3')).toBe('alien');
  });

  test('loopback is skipped, not classified alien', () => {
    // Otherwise every firewall in the fleet fails onboarding on `lo`.
    const cs = classifyInterfaces(
      [
        { name: 'lo', ip: '127.0.0.1' },
        { name: 'eth0', ip: '10.226.20.1' },
      ],
      THREE_DECLARED,
    );
    expect(cs.map((c) => c.name)).toEqual(['eth0']);
  });
});

describe('externalEdge (§4.5)', () => {
  const publicA: InterfaceClassification = { name: 'eth3', ip: '203.0.113.100', role: 'external' };
  const publicB: InterfaceClassification = { name: 'eth4', ip: '198.51.100.7', role: 'external' };
  const zoneLeg: InterfaceClassification = {
    name: 'eth0',
    ip: '10.226.20.1',
    role: 'zone',
    zone: 'app',
  };

  test('no external interface — the production shape, delegating upstream', () => {
    expect(externalEdge([zoneLeg])).toEqual({ kind: 'none' });
  });

  test('exactly one needs no designation', () => {
    expect(externalEdge([zoneLeg, publicA])).toEqual({
      kind: 'single',
      name: 'eth3',
      ip: '203.0.113.100',
    });
  });

  test('two with no designation is AMBIGUOUS, naming both', () => {
    const edge = externalEdge([publicA, publicB]);
    expect(edge.kind).toBe('ambiguous');
    if (edge.kind !== 'ambiguous') throw new Error('unreachable');
    expect(edge.candidates.map((c) => c.ip)).toEqual(['203.0.113.100', '198.51.100.7']);
  });

  test('two with a designation proceeds with the designated one', () => {
    expect(externalEdge([publicA, publicB], '198.51.100.7')).toEqual({
      kind: 'single',
      name: 'eth4',
      ip: '198.51.100.7',
    });
  });

  test('a designation that matches nothing does NOT rescue an ambiguous edge', () => {
    // Silently falling back to the first would be the old behaviour wearing a
    // config key.
    expect(externalEdge([publicA, publicB], '192.0.2.1').kind).toBe('ambiguous');
  });
});

describe('defaultRouteFinding — D11 (§4.9)', () => {
  const external: InterfaceClassification = { name: 'eth3', ip: '203.0.113.100', role: 'external' };
  const internal: InterfaceClassification = {
    name: 'eth2',
    ip: '10.226.1.254',
    role: 'zone',
    zone: 'internal',
  };
  const dmz: InterfaceClassification = {
    name: 'eth1',
    ip: '10.226.10.1',
    role: 'zone',
    zone: 'dmz',
  };
  const upstream: InterfaceClassification = {
    name: 'eth0',
    ip: '192.168.0.35',
    role: 'zone',
    zone: 'upstream',
  };
  const alien: InterfaceClassification = { name: 'wg0', ip: '10.255.255.1', role: 'alien' };

  test('default route on the external leg passes — the firewall owns its WAN', () => {
    expect(defaultRouteFinding([internal, external], 'eth3')).toBeNull();
  });

  test('default route on the internal leg passes — downstream via an upstream router', () => {
    // celilo's own production shape: fw-main egresses via greenwave.
    expect(defaultRouteFinding([internal, dmz], 'eth2')).toBeNull();
  });

  test('a configured upstream transit leg passes without redefining internal', () => {
    expect(defaultRouteFinding([upstream, internal], 'eth0', 'upstream')).toBeNull();
  });

  test('the protected internal leg is not accepted when upstream is configured separately', () => {
    const finding = defaultRouteFinding([upstream, internal], 'eth2', 'upstream');
    expect(finding?.message).toContain('zone:internal');
    expect(finding?.message).toContain('configured upstream leg (upstream');
  });

  test('default route on a segmented zone is a finding, naming the leg and its role', () => {
    const finding = defaultRouteFinding([internal, dmz], 'eth1');
    expect(finding?.code).toBe('default-route-off-edge');
    expect(finding?.message).toContain('eth1');
    expect(finding?.message).toContain('zone:dmz');
  });

  test('default route on an alien leg is a finding', () => {
    const finding = defaultRouteFinding([internal, alien], 'wg0');
    expect(finding?.message).toContain('alien');
  });

  test('default route on an interface celilo could not classify is a finding', () => {
    expect(defaultRouteFinding([internal], 'eth9')?.message).toContain('eth9');
  });

  test('no default route at all is a finding, not silence', () => {
    expect(defaultRouteFinding([internal], null)?.code).toBe('default-route-off-edge');
  });
});
