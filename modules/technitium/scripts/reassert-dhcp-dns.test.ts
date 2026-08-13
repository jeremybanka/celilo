import { describe, expect, test } from 'bun:test';
import type { DeployedSystem, DhcpServerCapability } from '@celilo/capabilities';
import { reassertDhcpDns } from './reassert-dhcp-dns';

function makeLogger() {
  const messages: string[] = [];
  return {
    messages,
    info: (m: string) => messages.push(`info:${m}`),
    warn: (m: string) => messages.push(`warn:${m}`),
    error: (m: string) => messages.push(`error:${m}`),
    success: (m: string) => messages.push(`success:${m}`),
  };
}

/** A dhcp_server stub that records writes and can drift between reads. */
function makeDhcp(reads: string[][]) {
  const writes: string[][] = [];
  let call = 0;
  return {
    writes,
    capability: {
      getDnsServers: async () => reads[Math.min(call++, reads.length - 1)],
      setDnsServers: async (servers: string[]) => {
        writes.push(servers);
      },
      setDomainName: async () => {},
      getDomainName: async () => '',
    } as unknown as DhcpServerCapability,
  };
}

const systems = [{ ipv4_address: '10.0.20.30' }] as DeployedSystem[];

describe('reassertDhcpDns', () => {
  test('writes nothing when the device already serves the wanted value', async () => {
    const dhcp = makeDhcp([['192.168.0.151']]);
    const logger = makeLogger();

    await reassertDhcpDns({
      config: { dns_ingress_ip: '192.168.0.151' },
      systems,
      logger,
      dhcp: dhcp.capability,
    });

    expect(dhcp.writes).toEqual([]);
  });

  test('re-asserts when the router has prepended itself', async () => {
    // The exact Q1000K drift shape from celilo#739.
    const dhcp = makeDhcp([['192.168.0.1', '192.168.0.151'], ['192.168.0.151']]);
    const logger = makeLogger();

    await reassertDhcpDns({
      config: { dns_ingress_ip: '192.168.0.151' },
      systems,
      logger,
      dhcp: dhcp.capability,
    });

    expect(dhcp.writes).toEqual([['192.168.0.151']]);
  });

  test('a value that does not survive the write throws rather than reporting success', async () => {
    const dhcp = makeDhcp([['192.168.0.1'], ['192.168.0.1']]);
    const logger = makeLogger();

    await expect(
      reassertDhcpDns({
        config: { dns_ingress_ip: '192.168.0.151' },
        systems,
        logger,
        dhcp: dhcp.capability,
      }),
    ).rejects.toThrow('did not take');
  });

  test('falls back to the resolver own IP when no ingress is configured', async () => {
    const dhcp = makeDhcp([['192.168.0.1'], ['10.0.20.30']]);
    const logger = makeLogger();

    await reassertDhcpDns({
      config: { dns_ingress_ip: '' },
      systems,
      logger,
      dhcp: dhcp.capability,
    });

    expect(dhcp.writes).toEqual([['10.0.20.30']]);
  });

  test('is a no-op without a dhcp_server capability', async () => {
    const logger = makeLogger();

    await reassertDhcpDns({
      config: { dns_ingress_ip: '192.168.0.151' },
      systems,
      logger,
      dhcp: undefined,
    });

    expect(logger.messages.some((m) => m.includes('nothing to re-assert'))).toBe(true);
  });

  test('does not guess an address when there is neither ingress nor system', async () => {
    const dhcp = makeDhcp([['192.168.0.1']]);
    const logger = makeLogger();

    await reassertDhcpDns({
      config: { dns_ingress_ip: '' },
      systems: [],
      logger,
      dhcp: dhcp.capability,
    });

    expect(dhcp.writes).toEqual([]);
  });
});
