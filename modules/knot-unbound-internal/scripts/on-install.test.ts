import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type { DhcpServerCapability } from '@celilo/capabilities';
import { knotOnInstall } from './on-install';
import type { DnsInternalConfig } from '../celilo/types';

const baseConfig = {
  primary_zone: 'example.org',
  target_ip: '10.0.10.5',
} as unknown as DnsInternalConfig;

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

describe('knotOnInstall', () => {
  test('warns and no-ops when target_ip is missing', async () => {
    const logger = createSilentLogger();
    const config = { ...baseConfig, target_ip: '' } as unknown as DnsInternalConfig;

    await knotOnInstall({ config, logger, capabilities: {} });

    expect(logger.messages.some((m) => m.level === 'warn' && m.message.includes('No container IP'))).toBe(
      true,
    );
  });

  test('logs info and returns when dhcp_server is missing', async () => {
    const logger = createSilentLogger();

    await knotOnInstall({ config: baseConfig, logger, capabilities: {} });

    expect(logger.messages.some((m) => m.message.includes('No dhcp_server capability'))).toBe(
      true,
    );
  });

  test('strips CIDR from target_ip before handing to DHCP', async () => {
    const dhcp = makeDhcp();
    const config = { ...baseConfig, target_ip: '10.0.10.5/24' } as unknown as DnsInternalConfig;

    await knotOnInstall({
      config,
      logger: createSilentLogger(),
      capabilities: { dhcp_server: dhcp },
    });

    expect(dhcp.setCalls[0]).toBe('setDns:10.0.10.5');
  });

  test('calls setDnsServers then setDomainName with primary_zone', async () => {
    const dhcp = makeDhcp();

    await knotOnInstall({
      config: baseConfig,
      logger: createSilentLogger(),
      capabilities: { dhcp_server: dhcp },
    });

    expect(dhcp.setCalls).toEqual(['setDns:10.0.10.5', 'setDomain:example.org']);
  });

  test('skips setDomainName when primary_zone missing', async () => {
    const dhcp = makeDhcp();
    const config = { ...baseConfig, primary_zone: '' } as unknown as DnsInternalConfig;

    await knotOnInstall({
      config,
      logger: createSilentLogger(),
      capabilities: { dhcp_server: dhcp },
    });

    expect(dhcp.setCalls.some((c) => c.startsWith('setDomain:'))).toBe(false);
  });
});
