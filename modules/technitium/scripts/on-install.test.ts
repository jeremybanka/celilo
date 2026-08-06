import { describe, expect, test } from 'bun:test';
import type { DeployedSystem } from '@celilo/capabilities';
import { createSilentLogger } from '@celilo/capabilities';
import type { DhcpServerCapability } from '@celilo/capabilities';
import type { TechnitiumConfig } from '../celilo/types';
import { technitiumOnInstall } from './on-install';

const baseConfig = {
  hostname: 'dns',
  domain: 'example.org',
  upstream_dns: '1.1.1.1',
} as unknown as TechnitiumConfig;

const baseSystems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'dns',
    ipv4_address: '10.0.10.5',
    zone: 'internal',
    infrastructure: { type: 'container_service' },
  },
];

function makeDhcp(): DhcpServerCapability & { setCalls: string[] } {
  const state = {
    dnsServers: ['192.168.0.1'] as string[],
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

describe('technitiumOnInstall', () => {
  test('warns when no deployed system', async () => {
    const logger = createSilentLogger();

    await technitiumOnInstall({ config: baseConfig, systems: [], logger, capabilities: {} });

    expect(
      logger.messages.some(
        (m) => m.level === 'warn' && m.message.includes('No deployed system found'),
      ),
    ).toBe(true);
  });

  test('info-logs and exits when dhcp_server missing', async () => {
    const logger = createSilentLogger();

    await technitiumOnInstall({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: {},
    });

    expect(logger.messages.some((m) => m.message.includes('No dhcp_server capability'))).toBe(true);
  });

  test('uses the deployed system ipv4_address', async () => {
    const dhcp = makeDhcp();

    await technitiumOnInstall({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { dhcp_server: dhcp },
    });

    expect(dhcp.setCalls[0]).toBe('setDns:10.0.10.5');
  });

  test('logs previous DNS servers before changing them', async () => {
    const dhcp = makeDhcp();
    const logger = createSilentLogger();

    await technitiumOnInstall({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: { dhcp_server: dhcp },
    });

    expect(
      logger.messages.some((m) => m.message.includes('Previous DHCP DNS servers: 192.168.0.1')),
    ).toBe(true);
  });

  test('sets search domain to domain', async () => {
    const dhcp = makeDhcp();

    await technitiumOnInstall({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { dhcp_server: dhcp },
    });

    expect(dhcp.setCalls).toEqual(['setDns:10.0.10.5', 'setDomain:example.org']);
  });

  test('skips setDomainName when domain missing', async () => {
    const dhcp = makeDhcp();
    const config = { ...baseConfig, domain: '' } as unknown as TechnitiumConfig;

    await technitiumOnInstall({
      config,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { dhcp_server: dhcp },
    });

    expect(dhcp.setCalls.every((c) => !c.startsWith('setDomain:'))).toBe(true);
  });
});

describe('technitiumOnInstall: dhcp_server is optional on FAILURE, not just absence', () => {
  // Regression: greenwave's router client had no request timeout, so a wedged
  // `Device.DHCPv4.Server.Pool.1.` endpoint hung until the 30s hook budget
  // expired. on_install aborted AFTER the zones, resolver and :53 ingress were
  // already in place, leaving technitium in DEPLOYED -- which skipped the
  // deploy's internal-DNS backfill and left every internal zone answering
  // empty. DHCP is a convenience; it must never cost us the resolver.
  function failingDhcp(message: string): DhcpServerCapability {
    return {
      async getDnsServers(): Promise<string[]> {
        throw new Error(message);
      },
      async setDnsServers(): Promise<void> {
        throw new Error(message);
      },
      async getDomainName(): Promise<string> {
        throw new Error(message);
      },
      async setDomainName(): Promise<void> {
        throw new Error(message);
      },
    };
  }

  test('a hanging/failing DHCP call does not abort the hook', async () => {
    const logger = createSilentLogger();

    // The assertion that matters: it RESOLVES rather than rejecting.
    await technitiumOnInstall({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: { dhcp_server: failingDhcp('router request timed out after 8000ms') },
    });

    expect(
      logger.messages.some(
        (m) => m.level === 'warn' && m.message.includes('DHCP DNS configuration failed'),
      ),
    ).toBe(true);
  });

  test('the warning tells the operator what to set by hand', async () => {
    const logger = createSilentLogger();

    await technitiumOnInstall({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: { dhcp_server: failingDhcp('boom') },
    });

    const warning = logger.messages.find((m) => m.level === 'warn')?.message ?? '';
    expect(warning).toContain('10.0.10.5');
    expect(warning).toContain('boom');
  });

  test('a failure partway through (set succeeds, read-back fails) still resolves', async () => {
    const logger = createSilentLogger();
    const dhcp: DhcpServerCapability = {
      async getDnsServers(): Promise<string[]> {
        return ['192.168.0.1'];
      },
      async setDnsServers(): Promise<void> {},
      async getDomainName(): Promise<string> {
        throw new Error('read-back failed');
      },
      async setDomainName(): Promise<void> {},
    };

    await technitiumOnInstall({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: { dhcp_server: dhcp },
    });

    expect(logger.messages.some((m) => m.level === 'warn')).toBe(true);
  });
});
