import { describe, expect, test } from 'bun:test';
import { createMockFetcher } from '@celilo/capabilities';
import type { MockFetchResponse } from '@celilo/capabilities';
import type { AxonConfig } from '../celilo/types';
import { axonOnInstall } from './on-install';

const loginOk: MockFetchResponse = {
  match: '/cgi/cgi_action',
  headers: { 'set-cookie': 'Session-Id=s' },
};

function poolResponse(start: string, end: string, once = false): MockFetchResponse {
  return {
    match: 'Device.DHCPv4.Server.Pool.1.',
    once,
    body: {
      Objects: [
        {
          Param: [
            { ParamName: 'MinAddress', ParamValue: start },
            { ParamName: 'MaxAddress', ParamValue: end },
          ],
        },
      ],
    },
  };
}

function makeLogger() {
  const messages: string[] = [];
  return {
    messages,
    info: (m: string) => messages.push(m),
    warn: (m: string) => messages.push(m),
    error: (m: string) => messages.push(m),
    success: (m: string) => messages.push(m),
  };
}

const secrets = { router_username: 'admin', router_password: 'pw' };

function config(overrides: Partial<AxonConfig> = {}): AxonConfig {
  return { router_ip: '192.168.0.1', port_forwards: [], ...overrides } as AxonConfig;
}

describe('axonOnInstall', () => {
  test('does not touch the router when no pool is configured', async () => {
    const { fetch, calls } = createMockFetcher([loginOk]);
    const logger = makeLogger();

    await axonOnInstall({ config: config(), secrets, logger, fetchImpl: fetch });

    expect(calls.length).toBe(0);
    expect(logger.messages.some((m) => m.includes('leaving the router pool as-is'))).toBe(true);
  });

  test('sets the pool when it differs, and verifies the result', async () => {
    const { fetch, calls } = createMockFetcher([
      loginOk,
      poolResponse('192.168.0.2', '192.168.0.254', true),
      { match: 'cgi_set', body: { Result: 'OK' } },
      poolResponse('192.168.0.2', '192.168.0.150'),
      loginOk,
    ]);
    const logger = makeLogger();

    await axonOnInstall({
      config: config({ dhcp_pool_start: '192.168.0.2', dhcp_pool_end: '192.168.0.150' }),
      secrets,
      logger,
      fetchImpl: fetch,
    });

    const setCall = calls.find((c) => c.url.includes('cgi_set'));
    expect(setCall).toBeDefined();
    const body = setCall?.init?.body as URLSearchParams;
    expect(body.get('MinAddress')).toBe('192.168.0.2');
    expect(body.get('MaxAddress')).toBe('192.168.0.150');
  });

  test('writes nothing when the router already has the wanted pool', async () => {
    const { fetch, calls } = createMockFetcher([
      loginOk,
      poolResponse('192.168.0.2', '192.168.0.150'),
      loginOk,
    ]);
    const logger = makeLogger();

    await axonOnInstall({
      config: config({ dhcp_pool_start: '192.168.0.2', dhcp_pool_end: '192.168.0.150' }),
      secrets,
      logger,
      fetchImpl: fetch,
    });

    expect(calls.some((c) => c.url.includes('cgi_set'))).toBe(false);
  });

  test('throws when the router reports a different pool after the write', async () => {
    const { fetch } = createMockFetcher([
      loginOk,
      poolResponse('192.168.0.2', '192.168.0.254', true),
      { match: 'cgi_set', body: { Result: 'OK' } },
      // Device accepted the call but kept its old range.
      poolResponse('192.168.0.2', '192.168.0.254'),
      loginOk,
    ]);
    const logger = makeLogger();

    await expect(
      axonOnInstall({
        config: config({ dhcp_pool_start: '192.168.0.2', dhcp_pool_end: '192.168.0.150' }),
        secrets,
        logger,
        fetchImpl: fetch,
      }),
    ).rejects.toThrow('Router did not accept the DHCP pool');
  });

  test('an incoherent pool fails before the router is dialled', async () => {
    const { fetch, calls } = createMockFetcher([loginOk]);
    const logger = makeLogger();

    await expect(
      axonOnInstall({
        // .1 is the router itself.
        config: config({ dhcp_pool_start: '192.168.0.1', dhcp_pool_end: '192.168.0.150' }),
        secrets,
        logger,
        fetchImpl: fetch,
      }),
    ).rejects.toThrow("contains the router's own address");

    expect(calls.length).toBe(0);
  });
});
