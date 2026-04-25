import { describe, expect, test } from 'bun:test';
import { createMockFetcher, createSilentLogger } from '@celilo/capabilities';
import type { MockFetchResponse } from '@celilo/capabilities';
import { diffPortForwards, greenwaveHealthCheck } from './health-check';
import type { PortForwardRecord } from './port-forward-registry';
import type { GreenwaveConfig } from '../celilo/types';

const config = { router_ip: '192.168.0.1', port_forwards: [] } as unknown as GreenwaveConfig;
const secrets = { router_username: 'admin', router_password: 'pw' };

const loginOk: MockFetchResponse = {
  match: '/cgi/cgi_action',
  headers: { 'set-cookie': 'Session-Id=s' },
};
const publicIpOk: MockFetchResponse = {
  match: 'Device.IP.Interface.3.IPv4Address.1.',
  body: { Objects: [{ Param: [{ ParamName: 'IPAddress', ParamValue: '203.0.113.5' }] }] },
};
const portsEmpty: MockFetchResponse = {
  match: 'Device.NAT.PortMapping.',
  body: { Objects: [] },
};

function makeForward(port: number, ip: string, desc = 'x'): PortForwardRecord {
  return {
    externalPort: port,
    internalIp: ip,
    internalPort: port,
    protocol: 'TCP',
    description: desc,
    registeredAt: '2026-01-01T00:00:00Z',
  };
}

describe('diffPortForwards', () => {
  test('returns empty when every expected entry is present and enabled', () => {
    const expected = [makeForward(80, '192.168.0.253')];
    const actual = [
      {
        objName: 'Device.NAT.PortMapping.1.',
        externalPort: 80,
        internalPort: 80,
        internalIp: '192.168.0.253',
        protocol: 'TCP' as const,
        description: 'x',
        enabled: true,
        via: 'UI',
      },
    ];
    expect(diffPortForwards(expected, actual)).toEqual([]);
  });

  test('treats disabled router entries as missing', () => {
    const expected = [makeForward(80, '192.168.0.253')];
    const actual = [
      {
        objName: 'Device.NAT.PortMapping.1.',
        externalPort: 80,
        internalPort: 80,
        internalIp: '192.168.0.253',
        protocol: 'TCP' as const,
        description: 'x',
        enabled: false,
        via: 'UI',
      },
    ];
    expect(diffPortForwards(expected, actual)).toHaveLength(1);
  });

  test('matches on port + protocol + internalIp triple', () => {
    const expected = [
      makeForward(80, '192.168.0.253'),
      makeForward(443, '192.168.0.253'),
    ];
    const actual = [
      {
        objName: 'Device.NAT.PortMapping.1.',
        externalPort: 80,
        internalPort: 80,
        internalIp: '192.168.0.253',
        protocol: 'TCP' as const,
        description: 'x',
        enabled: true,
        via: 'UI',
      },
    ];
    const missing = diffPortForwards(expected, actual);
    expect(missing).toHaveLength(1);
    expect(missing[0].externalPort).toBe(443);
  });
});

describe('greenwaveHealthCheck', () => {
  test('returns unhealthy immediately when login fails', async () => {
    const { fetch } = createMockFetcher([{ match: '/cgi/cgi_action', status: 444 }]);

    const result = await greenwaveHealthCheck({
      fetchImpl: fetch,
      config,
      secrets,
      logger: createSilentLogger(),
      getExpectedForwards: () => [],
    });

    expect(result.status).toBe('unhealthy');
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0].name).toBe('router_access');
  });

  test('healthy when login + public IP + empty registry all succeed', async () => {
    const { fetch } = createMockFetcher([loginOk, publicIpOk, portsEmpty, loginOk]);

    const result = await greenwaveHealthCheck({
      fetchImpl: fetch,
      config,
      secrets,
      logger: createSilentLogger(),
      getExpectedForwards: () => [],
    });

    expect(result.status).toBe('healthy');
    expect(result.checks.map((c) => c.name)).toEqual([
      'router_access',
      'public_ip',
      'port_forwards',
    ]);
  });

  test('unhealthy when public IP query fails (but still completes all checks)', async () => {
    const { fetch } = createMockFetcher([
      loginOk,
      { match: 'Device.IP.Interface.3.IPv4Address.1.', status: 500 },
      portsEmpty,
      loginOk,
    ]);

    const result = await greenwaveHealthCheck({
      fetchImpl: fetch,
      config,
      secrets,
      logger: createSilentLogger(),
      getExpectedForwards: () => [],
    });

    expect(result.status).toBe('unhealthy');
    const ip = result.checks.find((c) => c.name === 'public_ip');
    expect(ip?.status).toBe('fail');
  });

  test('fails port_forwards check when expected registry entry is missing from router', async () => {
    const expected = [makeForward(80, '192.168.0.253', 'Caddy')];
    const { fetch } = createMockFetcher([loginOk, publicIpOk, portsEmpty, loginOk]);

    const result = await greenwaveHealthCheck({
      fetchImpl: fetch,
      config,
      secrets,
      logger: createSilentLogger(),
      getExpectedForwards: () => expected,
    });

    expect(result.status).toBe('unhealthy');
    const pf = result.checks.find((c) => c.name === 'port_forwards');
    expect(pf?.status).toBe('fail');
    expect(pf?.message).toContain('1 of 1');
  });

  test('logs out even when checks fail', async () => {
    const { fetch, calls } = createMockFetcher([
      loginOk,
      { match: 'Device.IP.Interface.3.IPv4Address.1.', status: 500 },
      { match: 'Device.NAT.PortMapping.', status: 500 },
      loginOk,
    ]);

    await greenwaveHealthCheck({
      fetchImpl: fetch,
      config,
      secrets,
      logger: createSilentLogger(),
      getExpectedForwards: () => [],
    });

    // Login (1st action), then logout (last action) = 2 cgi_action calls.
    const actionCalls = calls.filter((c) => c.url.includes('/cgi/cgi_action'));
    expect(actionCalls.length).toBeGreaterThanOrEqual(2);
  });
});
