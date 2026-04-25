import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type { DhcpServerCapability } from '@celilo/capabilities';
import { technitiumOnInstall } from './on-install';
import type { TechnitiumConfig } from '../celilo/types';

const baseConfig = {
  hostname: 'dns',
  primary_zone: 'example.org',
  upstream_dns: '1.1.1.1',
  target_ip: '10.0.10.5',
} as unknown as TechnitiumConfig;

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
  test('warns when target_ip missing', async () => {
    const logger = createSilentLogger();
    const config = { ...baseConfig, target_ip: '' } as unknown as TechnitiumConfig;

    await technitiumOnInstall({ config, logger, capabilities: {} });

    expect(logger.messages.some((m) => m.level === 'warn' && m.message.includes('No container IP'))).toBe(
      true,
    );
  });

  test('info-logs and exits when dhcp_server missing', async () => {
    const logger = createSilentLogger();

    await technitiumOnInstall({ config: baseConfig, logger, capabilities: {} });

    expect(logger.messages.some((m) => m.message.includes('No dhcp_server capability'))).toBe(
      true,
    );
  });

  test('strips CIDR from target_ip before handing to DHCP', async () => {
    const dhcp = makeDhcp();
    const config = { ...baseConfig, target_ip: '10.0.10.5/24' } as unknown as TechnitiumConfig;

    await technitiumOnInstall({
      config,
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
      logger,
      capabilities: { dhcp_server: dhcp },
    });

    expect(logger.messages.some((m) => m.message.includes('Previous DHCP DNS servers: 192.168.0.1'))).toBe(
      true,
    );
  });

  test('sets search domain to primary_zone', async () => {
    const dhcp = makeDhcp();

    await technitiumOnInstall({
      config: baseConfig,
      logger: createSilentLogger(),
      capabilities: { dhcp_server: dhcp },
    });

    expect(dhcp.setCalls).toEqual(['setDns:10.0.10.5', 'setDomain:example.org']);
  });

  test('skips setDomainName when primary_zone missing', async () => {
    const dhcp = makeDhcp();
    const config = { ...baseConfig, primary_zone: '' } as unknown as TechnitiumConfig;

    await technitiumOnInstall({
      config,
      logger: createSilentLogger(),
      capabilities: { dhcp_server: dhcp },
    });

    expect(dhcp.setCalls.every((c) => !c.startsWith('setDomain:'))).toBe(true);
  });
});
