import { describe, expect, test } from 'bun:test';
import type { DeployedSystem } from '@celilo/capabilities';
import { createSilentLogger } from '@celilo/capabilities';
import type { DhcpServerCapability } from '@celilo/capabilities';
import type { KnotUnboundInternalConfig } from '../celilo/types';
import { knotOnInstall, parseConfigGetValue } from './on-install';

/** Records celilo CLI calls; answers `config get dns.primary` from a seed. */
function makeRunCelilo(priorPrimary?: string): ((args: string[]) => string) & {
  calls: string[][];
} {
  const calls: string[][] = [];
  const fn = (args: string[]): string => {
    calls.push(args);
    if (args[1] === 'config' && args[2] === 'get' && args[3] === 'dns.primary') {
      if (priorPrimary === undefined) throw new Error('System config key not found: dns.primary');
      return `dns.primary = ${priorPrimary}`;
    }
    return '';
  };
  return Object.assign(fn, { calls });
}

const baseConfig = {
  domain: 'example.org',
} as unknown as KnotUnboundInternalConfig;

const baseSystems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'dns',
    ipv4_address: '10.0.10.5',
    zone: 'internal',
    infrastructure: { type: 'container_service' },
  },
];

function makeDhcp(): DhcpServerCapability & {
  dnsServers: string[];
  domainName: string;
  setCalls: string[];
} {
  const state = {
    dnsServers: ['8.8.8.8'] as string[],
    domainName: 'old.example.org',
    setCalls: [] as string[],
  };
  return Object.assign(state, {
    async setDnsServers(servers: string[]) {
      state.setCalls.push(`setDns:${servers.join(',')}`);
      state.dnsServers = servers;
    },
    async getDnsServers() {
      return state.dnsServers;
    },
    async setDomainName(domain: string) {
      state.setCalls.push(`setDomain:${domain}`);
      state.domainName = domain;
    },
    async getDomainName() {
      return state.domainName;
    },
  });
}

function makeFirewall(): {
  exposeService(req: {
    internalIp: string;
    ports: number[];
    protocol?: string;
    ingressIp?: string;
    description: string;
  }): Promise<{ externalIp: string; natIp: string }>;
  unexposeService(): Promise<void>;
  listExposedServices(): Promise<[]>;
  calls: Array<{ internalIp: string; ports: number[]; protocol?: string; ingressIp?: string }>;
} {
  const calls: Array<{
    internalIp: string;
    ports: number[];
    protocol?: string;
    ingressIp?: string;
  }> = [];
  return {
    calls,
    async exposeService(req) {
      calls.push({
        internalIp: req.internalIp,
        ports: req.ports,
        protocol: req.protocol,
        ingressIp: req.ingressIp,
      });
      return { externalIp: req.ingressIp ?? '', natIp: req.ingressIp ?? '' };
    },
    async unexposeService() {},
    async listExposedServices() {
      return [];
    },
  };
}

describe('knotOnInstall DNS-ingress exposure (ISS-0156)', () => {
  const cfg = (extra: Record<string, unknown>) =>
    ({ domain: 'example.org', ...extra }) as unknown as KnotUnboundInternalConfig;

  test('exposes :53 (UDP + TCP) on the dedicated ingress IP when firewall + dns_ingress_ip present', async () => {
    const fw = makeFirewall();
    await knotOnInstall({
      config: cfg({ dns_ingress_ip: '192.168.0.252' }),
      systems: baseSystems, // resolver at 10.0.10.5
      logger: createSilentLogger(),
      // biome-ignore lint/suspicious/noExplicitAny: structural fake for the (newer) firewall cap
      capabilities: { firewall: fw as any },
    });
    expect(fw.calls).toHaveLength(2);
    expect(fw.calls.map((c) => c.protocol).sort()).toEqual(['TCP', 'UDP']);
    for (const c of fw.calls) {
      expect(c.internalIp).toBe('10.0.10.5'); // resolver's own (dmz) IP
      expect(c.ports).toEqual([53]);
      expect(c.ingressIp).toBe('192.168.0.252'); // dedicated internal-subnet ingress
    }
  });

  test('does nothing firewall-wise when no firewall capability', async () => {
    // No throw; protected zones reach the resolver directly.
    await knotOnInstall({
      config: cfg({ dns_ingress_ip: '192.168.0.252' }),
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: {},
    });
  });

  test('no exposeService when dns_ingress_ip is unset (no firewall fronting)', async () => {
    const fw = makeFirewall();
    await knotOnInstall({
      config: cfg({}),
      systems: baseSystems,
      logger: createSilentLogger(),
      // biome-ignore lint/suspicious/noExplicitAny: structural fake
      capabilities: { firewall: fw as any },
    });
    expect(fw.calls).toHaveLength(0);
  });
});

describe('knotOnInstall', () => {
  test('warns and no-ops when no system deployed', async () => {
    const logger = createSilentLogger();

    await knotOnInstall({ config: baseConfig, systems: [], logger, capabilities: {} });

    expect(
      logger.messages.some(
        (m) => m.level === 'warn' && m.message.includes('No deployed system found'),
      ),
    ).toBe(true);
  });

  test('logs info and returns when dhcp_server is missing', async () => {
    const logger = createSilentLogger();

    await knotOnInstall({ config: baseConfig, systems: baseSystems, logger, capabilities: {} });

    expect(logger.messages.some((m) => m.message.includes('No dhcp_server capability'))).toBe(true);
  });

  test('uses the deployed system ipv4_address', async () => {
    const dhcp = makeDhcp();

    await knotOnInstall({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { dhcp_server: dhcp },
    });

    expect(dhcp.setCalls[0]).toBe('setDns:10.0.10.5');
  });

  test('calls setDnsServers then setDomainName with domain', async () => {
    const dhcp = makeDhcp();

    await knotOnInstall({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { dhcp_server: dhcp },
    });

    expect(dhcp.setCalls).toEqual(['setDns:10.0.10.5', 'setDomain:example.org']);
  });

  test('hands DHCP the internal primary ingress and native secondary in order', async () => {
    const dhcp = makeDhcp();
    const config = {
      ...baseConfig,
      dns_ingress_ip: '10.77.20.10',
      secondary_ip: '10.77.20.11',
    } as KnotUnboundInternalConfig;

    await knotOnInstall({
      config,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { dhcp_server: dhcp },
    });

    expect(dhcp.setCalls[0]).toBe('setDns:10.77.20.10,10.77.20.11');
  });

  test('skips setDomainName when domain missing', async () => {
    const dhcp = makeDhcp();
    const config = { ...baseConfig, domain: '' } as unknown as KnotUnboundInternalConfig;

    await knotOnInstall({
      config,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { dhcp_server: dhcp },
    });

    expect(dhcp.setCalls.some((c) => c.startsWith('setDomain:'))).toBe(false);
  });

  test('repoints dns.primary at this resolver, demoting prior upstream to fallback', async () => {
    const runCelilo = makeRunCelilo('203.0.113.1');
    await knotOnInstall({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: {},
      runCelilo,
    });
    // First reads current dns.primary, then applies the handoff.
    expect(runCelilo.calls[0]).toEqual(['system', 'config', 'get', 'dns.primary']);
    expect(runCelilo.calls[1]).toEqual([
      'system',
      'apply-config',
      'dns.primary=10.0.10.5',
      'dns.fallback=203.0.113.1',
    ]);
  });

  test('configures the managed primary/fallback pair without reading or preserving public DNS', async () => {
    const runCelilo = makeRunCelilo('203.0.113.1');
    const config = {
      ...baseConfig,
      dns_ingress_ip: '10.77.20.10',
      secondary_ip: '10.77.20.11',
    } as KnotUnboundInternalConfig;
    await knotOnInstall({
      config,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: {},
      runCelilo,
    });
    expect(runCelilo.calls).toEqual([
      [
        'system',
        'apply-config',
        'dns.primary=10.77.20.10',
        'dns.fallback=10.77.20.11',
      ],
    ]);
  });

  test('repoints without a fallback when no prior dns.primary is set', async () => {
    const runCelilo = makeRunCelilo(undefined); // get throws (not found)
    await knotOnInstall({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: {},
      runCelilo,
    });
    expect(runCelilo.calls[1]).toEqual(['system', 'apply-config', 'dns.primary=10.0.10.5']);
  });

  test('skips the dns handoff entirely when no runCelilo is injected', async () => {
    // Existing callers (and unit tests) that omit runCelilo must not break.
    await knotOnInstall({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: {},
    });
    // Nothing to assert beyond "did not throw" — the dhcp path still no-ops.
  });
});

describe('parseConfigGetValue', () => {
  test('extracts the value from `key = value` output', () => {
    expect(parseConfigGetValue('dns.primary = 192.168.0.10', 'dns.primary')).toBe('192.168.0.10');
  });

  test('tolerates ANSI colour codes', () => {
    expect(parseConfigGetValue('[90mdns.primary[39m = 10.0.0.1', 'dns.primary')).toBe('10.0.0.1');
  });

  test('returns undefined when the key is absent', () => {
    expect(parseConfigGetValue('System config key not found: dns.primary', 'dns.primary')).toBe(
      undefined,
    );
  });
});
