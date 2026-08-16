/**
 * What `deployFirewall` DECLARES must match what the topology actually WIRES.
 *
 * `deployFirewall(opts)` was doing two jobs with one list. `opts.zones` said
 * which zones got addressing written to system config, while the same list was
 * also passed as `module config set iptables zones` — a claim about the
 * firewall's *hardware*, the set of networks the box holds a leg on.
 *
 * Those two are not the same thing and were not equal. The compose generator
 * wires fw-main to internal + dmz + app + secure **unconditionally**, whatever a
 * test declares, while roughly twenty call sites passed `['dmz']`. So nearly
 * every test under-declared its firewall by two or three legs, and nothing
 * noticed, because nothing compared them.
 *
 * It matters beyond tidiness: under `firewall-interface-classification` an
 * interface celilo cannot attribute to a declared zone classifies as `alien`, and
 * an undeclared leg is exactly that. A suite that under-declares by default would
 * report alien interfaces on every firewall in every test — and the reflex fix
 * would be to widen the classifier rather than to fix the declaration.
 *
 * `firewallZoneLegs(topology)` is now the single source of truth: the compose
 * services derive their `networks:` block from it, and `deployFirewall` derives
 * the declared list from it. This test holds the two ends together so a new leg
 * cannot be added in one place only.
 *
 * Since `networks-are-declared-not-written`, the two jobs are one by
 * construction rather than by this test's vigilance: `iptables` declares
 * `requires.networks: [{from: $self:zones}]`, so the networks it needs defined
 * ARE its legs, resolved from the same value. This test still earns its place —
 * it holds the compose topology and the declared list together, which is the
 * half no manifest can enforce.
 *
 * openspec: firewall-interface-classification §3 (design D8);
 * networks-are-declared-not-written §3.2
 */

import { describe, expect, test } from 'bun:test';
import { parse } from 'yaml';
import { firewallZoneLegs, generateTestComposeYaml } from '../src/docker-compose-generator';
import type { NetworkConfig, TopologyPreset } from '../src/types';

function baseConfig(topology: TopologyPreset): NetworkConfig {
  return {
    topology,
    dmzMachines: [],
    appMachines: [],
    secureMachines: [],
    internalMachines: [],
    secureMgmtMachines: [],
    dhcpClient: false,
    signalCli: false,
    signalSim: false,
    signalRelease: false,
    observers: [],
    domain: 'iamtheinternet.org',
    ddnsPassword: 'test123',
    verifyRouting: false,
    managementVolumes: [],
  } as NetworkConfig;
}

/** The docker networks fw-main is actually attached to, read from the compose. */
function fwMainNetworks(topology: TopologyPreset): string[] {
  const compose = parse(generateTestComposeYaml(baseConfig(topology), undefined)) as {
    services: Record<string, { networks?: Record<string, unknown> }>;
  };
  const fwMain = compose.services['fw-main'];
  if (!fwMain?.networks) throw new Error(`no fw-main networks in the ${topology} compose`);
  return Object.keys(fwMain.networks).sort();
}

/**
 * The declared legs, expressed as docker network names. Every zone is its own
 * network except `external`, which rides on `isp-external`.
 */
function declaredAsNetworkNames(topology: TopologyPreset): string[] {
  return firewallZoneLegs(topology)
    .map((leg) => (leg === 'external' ? 'isp-external' : leg))
    .sort();
}

/**
 * The legs each topology is EXPECTED to wire, written out by hand on purpose.
 *
 * `firewallNetworks()` derives the compose block from `firewallZoneLegs()`, so
 * comparing those two to each other can never fail — they are the same value
 * twice, and a test that cannot fail is worse than no test (#519). This literal
 * is the independent side: changing the legs makes it fail until someone
 * deliberately updates it here, which is the moment to ask whether every test's
 * firewall really should grow a leg.
 */
const EXPECTED_LEGS: Record<TopologyPreset, string[]> = {
  default: ['app', 'dmz', 'internal', 'secure'],
  'direct-internet': ['app', 'dmz', 'internal', 'isp-external', 'secure'],
};

describe('the firewall declares exactly the legs the topology wires', () => {
  test.each(['default', 'direct-internet'] as const)(
    '%s wires exactly the expected legs',
    (topology) => {
      expect(fwMainNetworks(topology)).toEqual(EXPECTED_LEGS[topology]);
    },
  );

  test.each(['default', 'direct-internet'] as const)(
    '%s: declaration matches the compose wiring',
    (topology) => {
      expect(declaredAsNetworkNames(topology)).toEqual(fwMainNetworks(topology));
    },
  );

  test('default has no public leg — the production shape', () => {
    // The property the whole change rests on: downstream firewall, RFC1918 only.
    expect(firewallZoneLegs('default')).not.toContain('external');
    expect(fwMainNetworks('default')).not.toContain('isp-external');
  });

  test('direct-internet owns a public leg', () => {
    expect(firewallZoneLegs('direct-internet')).toContain('external');
    expect(fwMainNetworks('direct-internet')).toContain('isp-external');
  });

  test('every segmented zone is declared under both topologies', () => {
    // The original defect: call sites passing ['dmz'] against a four-leg box.
    for (const topology of ['default', 'direct-internet'] as const) {
      expect(firewallZoneLegs(topology)).toEqual(
        expect.arrayContaining(['internal', 'dmz', 'app', 'secure']),
      );
    }
  });
});
