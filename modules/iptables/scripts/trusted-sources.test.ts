/**
 * Trusted-source registration on the iptables provider.
 *
 * The behaviour under test is the one that retires `fw-keeper.sh`: a subnet
 * registered through the capability ends up in the RENDERED ruleset, so a
 * converge re-emits it instead of removing it. Rules that live only on the box
 * belong to no module, and the converge — correctly rebuilding from the
 * registry — wipes them.
 */

import { describe, expect, test } from 'bun:test';
import { createMockRunner } from '@celilo/capabilities';
import type {
  FirewallCapability,
  PortForward,
  RegisterTrustedSourceRequest,
  TrustedSource,
  TrustedSourceStore,
} from '@celilo/capabilities';
import { requireTrustedSources, supportsTrustedSources } from '@celilo/capabilities';
import { createFirewallWithDeps } from './firewall-functions';

const TIERS = [
  { name: 'dmz', subnet: '10.0.10.0/24' },
  { name: 'app', subnet: '10.0.20.0/24' },
  { name: 'secure', subnet: '10.0.30.0/24' },
];

const baseConfig = {
  firewallIp: '192.168.0.254',
  natIp: '192.168.0.253',
  zoneTiers: TIERS,
  trustedSubnets: ['192.168.0.0/24'],
  // Every leg the mock interface table reports, declared. Without this each one
  // classifies `alien`, and an alien interface on a firewall with no recorded
  // baseline refuses the converge (design D5, amended) — which is right, and is
  // not what these tests are about.
  declaredZones: [
    { zone: 'internal', subnet: '192.168.0.0/24' },
    ...TIERS.map((t) => ({ zone: t.name, subnet: t.subnet })),
  ],
};

const VPN_SUBNET = '10.255.255.0/24';

/** In-memory TrustedSourceStore — stamps `registeredBy` like the DB-backed one. */
function memTrustedStore(registeredBy = 'wireguard'): TrustedSourceStore {
  const rows = new Map<string, TrustedSource[]>();
  return {
    list: (fw) => rows.get(fw) ?? [],
    replace: (fw, s: RegisterTrustedSourceRequest) => {
      // Replaces this consumer's OWN rows and nobody else's — the declarative
      // shape (openspec/changes/consumer-removal-cleanup, D5b).
      const kept = (rows.get(fw) ?? []).filter((x) => x.registeredBy !== registeredBy);
      rows.set(fw, [
        ...kept,
        ...s.subnets.map((subnet) => ({ subnet, description: s.description, registeredBy })),
      ]);
    },
  };
}

function fwMock() {
  return createMockRunner([
    {
      // The pre-apply snapshot read (openspec/changes/firewall-converge-safety):
      // an empty box, so every converge here is a clean apply with no removals.
      match: '#CELILO-SECTION',
      result: {
        ok: true,
        stdout: [
          '#CELILO-SECTION persisted',
          '#CELILO-SECTION previous',
          '#CELILO-PREV-PRESENT',
          '#CELILO-SECTION live',
        ].join('\n'),
        stderr: '',
      },
    },
    {
      match: 'ip -o addr show scope global',
      result: {
        ok: true,
        stdout:
          '2: eth0 inet 192.168.0.254/24 scope global eth0\n3: eth1 inet 203.0.113.5/24 scope global eth1',
        stderr: '',
      },
    },
    {
      match: 'ip -o addr show to',
      result: { ok: true, stdout: '2: eth0 inet 192.168.0.254/24 scope global eth0', stderr: '' },
    },
    { match: 'ip addr add', result: { ok: true, stdout: '', stderr: '' } },
    {
      match: 'ip route show default',
      result: { ok: true, stdout: 'default via 203.0.113.1 dev eth1', stderr: '' },
    },
    { match: 'iptables-restore', result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    {
      match: 'iptables-managed-addresses.sh',
      result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' },
    },
    {
      match: 'celilo-iptables-addresses.service',
      result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' },
    },
  ]);
}

/** The LAST rendered ruleset shipped to a converge. */
function lastRuleset(calls: { cmd: string; input?: string }[]): string {
  const applies = calls.filter((c) => c.cmd.includes('iptables-restore'));
  return applies[applies.length - 1]?.input ?? '';
}

function reachRules(ruleset: string, subnet: string): string[] {
  return ruleset.split('\n').filter((l) => l.startsWith(`-A FORWARD -s ${subnet} -d `));
}

describe('trusted-source registration renders zone reach', () => {
  test('a registered subnet reaches every managed tier', async () => {
    const { run, calls } = fwMock();
    const fw = createFirewallWithDeps({
      hooks: {},
      run,
      config: baseConfig,
      store: { list: () => [], replace: () => {} },
      trustedSourceStore: memTrustedStore(),
    });

    if (!supportsTrustedSources(fw)) throw new Error('iptables must support trusted sources');
    await fw.registerTrustedSource({ subnets: [VPN_SUBNET], description: 'admin VPN clients' });

    const rules = reachRules(lastRuleset(calls), VPN_SUBNET);
    expect(rules).toEqual([
      `-A FORWARD -s ${VPN_SUBNET} -d 10.0.10.0/24 -j ACCEPT`,
      `-A FORWARD -s ${VPN_SUBNET} -d 10.0.20.0/24 -j ACCEPT`,
      `-A FORWARD -s ${VPN_SUBNET} -d 10.0.30.0/24 -j ACCEPT`,
    ]);
    // The derived control-plane subnet is untouched by the addition.
    expect(reachRules(lastRuleset(calls), '192.168.0.0/24')).toHaveLength(3);
  });

  test('reach survives a converge driven by an unrelated exposeService', async () => {
    // The exact regression fw-keeper.sh existed to paper over: another module's
    // deploy triggers a converge, and the VPN's rules must come back with it.
    const { run, calls } = fwMock();
    const forwards: PortForward[] = [];
    const fw = createFirewallWithDeps({
      hooks: {},
      run,
      config: baseConfig,
      store: {
        list: () => forwards,
        replace: (_fw, target, ports) => {
          for (const port of ports) {
            forwards.push({
              internalIp: target.internalIp,
              port,
              protocol: target.protocol,
              ingressIp: target.ingressIp,
              description: target.description,
              registeredBy: 'caddy',
            });
          }
        },
      },
      trustedSourceStore: memTrustedStore(),
    });

    if (!supportsTrustedSources(fw)) throw new Error('iptables must support trusted sources');
    await fw.registerTrustedSource({ subnets: [VPN_SUBNET], description: 'admin VPN clients' });
    await fw.exposeService({ internalIp: '10.0.10.10', ports: [443], description: 'caddy' });

    expect(reachRules(lastRuleset(calls), VPN_SUBNET)).toHaveLength(3);
  });

  test('registering twice is idempotent — the subnet renders once per tier', async () => {
    const { run, calls } = fwMock();
    const fw = createFirewallWithDeps({
      hooks: {},
      run,
      config: baseConfig,
      store: { list: () => [], replace: () => {} },
      trustedSourceStore: memTrustedStore(),
    });

    if (!supportsTrustedSources(fw)) throw new Error('iptables must support trusted sources');
    await fw.registerTrustedSource({ subnets: [VPN_SUBNET], description: 'admin VPN clients' });
    await fw.registerTrustedSource({ subnets: [VPN_SUBNET], description: 'admin VPN clients' });

    expect(reachRules(lastRuleset(calls), VPN_SUBNET)).toHaveLength(3);
    expect(await fw.listTrustedSources()).toEqual([
      { subnet: VPN_SUBNET, description: 'admin VPN clients', registeredBy: 'wireguard' },
    ]);
  });

  test('a subnet dropped from the declaration loses its reach', async () => {
    const { run, calls } = fwMock();
    const fw = createFirewallWithDeps({
      hooks: {},
      run,
      config: baseConfig,
      store: { list: () => [], replace: () => {} },
      trustedSourceStore: memTrustedStore(),
    });

    if (!supportsTrustedSources(fw)) throw new Error('iptables must support trusted sources');
    await fw.registerTrustedSource({ subnets: [VPN_SUBNET], description: 'admin VPN clients' });
    await fw.registerTrustedSource({ subnets: [], description: 'admin VPN clients' });

    expect(reachRules(lastRuleset(calls), VPN_SUBNET)).toEqual([]);
    // Withdrawing the VPN must not take the control plane with it.
    expect(reachRules(lastRuleset(calls), '192.168.0.0/24')).toHaveLength(3);
    expect(await fw.listTrustedSources()).toEqual([]);
  });

  // `config.trustedSubnets` is the BASE set (derived control plane + operator
  // override) and the registry is unioned in live — so a subnet an OPERATOR
  // named stays trusted after a module withdraws its own registration of the
  // same CIDR. The operator asked for it; the module's withdrawal is not theirs
  // to override.
  test('an operator-supplied subnet survives a module withdrawing the same CIDR', async () => {
    const { run, calls } = fwMock();
    const fw = createFirewallWithDeps({
      hooks: {},
      run,
      config: { ...baseConfig, trustedSubnets: ['192.168.0.0/24', VPN_SUBNET] },
      store: { list: () => [], replace: () => {} },
      trustedSourceStore: memTrustedStore(),
    });

    if (!supportsTrustedSources(fw)) throw new Error('iptables must support trusted sources');
    await fw.registerTrustedSource({ subnets: [VPN_SUBNET], description: 'admin VPN clients' });
    await fw.registerTrustedSource({ subnets: [], description: 'admin VPN clients' });

    expect(reachRules(lastRuleset(calls), VPN_SUBNET)).toHaveLength(3);
  });

  test('a subnet already in the derived set renders once, not twice', async () => {
    const { run, calls } = fwMock();
    const fw = createFirewallWithDeps({
      hooks: {},
      run,
      config: baseConfig,
      store: { list: () => [], replace: () => {} },
      trustedSourceStore: memTrustedStore(),
    });

    if (!supportsTrustedSources(fw)) throw new Error('iptables must support trusted sources');
    await fw.registerTrustedSource({
      subnets: ['192.168.0.0/24'],
      description: 'overlaps derived',
    });

    expect(reachRules(lastRuleset(calls), '192.168.0.0/24')).toHaveLength(3);
  });
});

describe('absence of trusted-source support is detectable and loud', () => {
  test('a provider built without the store leaves the methods undefined', () => {
    const { run } = fwMock();
    const fw = createFirewallWithDeps({
      hooks: {},
      run,
      config: baseConfig,
      store: { list: () => [], replace: () => {} },
    }) as FirewallCapability;

    expect(supportsTrustedSources(fw)).toBe(false);
    expect(fw.registerTrustedSource).toBeUndefined();
    expect(fw.listTrustedSources).toBeUndefined();
  });

  test('requiring it against an unsupporting provider throws, naming provider and subnet', () => {
    // Never "succeeds quietly": a VPN told it has reach it does not have is the
    // failure mode with no error at the point of failure.
    const unsupporting = {
      providerModuleId: 'greenwave',
      exposeService: async () => ({ externalIp: '', natIp: '' }),
      listExposedServices: async () => [],
    } as FirewallCapability;

    expect(() =>
      requireTrustedSources(unsupporting, { subnets: [VPN_SUBNET], consumer: 'wireguard' }),
    ).toThrow(/greenwave/);
    expect(() =>
      requireTrustedSources(unsupporting, { subnets: [VPN_SUBNET], consumer: 'wireguard' }),
    ).toThrow(new RegExp(VPN_SUBNET.replace(/[.\/]/g, '\\$&')));
  });

  test('a provider implementing only part of the pair does not count as supporting', () => {
    const partial = {
      providerModuleId: 'half-baked',
      exposeService: async () => ({ externalIp: '', natIp: '' }),
      listExposedServices: async () => [],
      registerTrustedSource: async () => {},
    } as FirewallCapability;

    expect(supportsTrustedSources(partial)).toBe(false);
    expect(() =>
      requireTrustedSources(partial, { subnets: [VPN_SUBNET], consumer: 'wireguard' }),
    ).toThrow(/half-baked/);
  });
});
