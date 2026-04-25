import { describe, expect, test } from 'bun:test';
import { createMockFetcher, createSilentLogger } from '@celilo/capabilities';
import { greenwaveValidateConfig } from './validate-config';
import type { GreenwaveConfig } from '../celilo/types';

const config = { router_ip: '192.168.0.1', port_forwards: [] } as unknown as GreenwaveConfig;
const secrets = {
  router_username: 'admin',
  router_password: 'pw',
};

describe('greenwaveValidateConfig', () => {
  test('returns the captured public_ip after login + query + logout', async () => {
    const { fetch, calls } = createMockFetcher([
      {
        match: '/cgi/cgi_action',
        headers: { 'set-cookie': 'Session-Id=s123' },
      },
      {
        match: 'cgi_get?Object=',
        body: { Objects: [{ Param: [{ ParamName: 'IPAddress', ParamValue: '203.0.113.5' }] }] },
      },
      {
        match: '/cgi/cgi_action',
        body: {},
      },
    ]);

    const result = await greenwaveValidateConfig({
      fetchImpl: fetch,
      config,
      secrets,
      logger: createSilentLogger(),
    });

    expect(result).toEqual({ public_ip: '203.0.113.5' });
    // Login, get-public-IP, logout → 3 calls
    expect(calls).toHaveLength(3);
  });

  test('logs out even when public-IP query fails', async () => {
    const { fetch, calls } = createMockFetcher([
      {
        match: '/cgi/cgi_action',
        headers: { 'set-cookie': 'Session-Id=s123' },
      },
      {
        match: 'cgi_get?Object=',
        status: 500,
      },
      {
        match: '/cgi/cgi_action',
        body: {},
      },
    ]);

    await expect(
      greenwaveValidateConfig({
        fetchImpl: fetch,
        config,
        secrets,
        logger: createSilentLogger(),
      }),
    ).rejects.toThrow(/HTTP 500/);

    // Still called logout (the 3rd cgi_action)
    const actionCalls = calls.filter((c) => c.url.includes('/cgi/cgi_action'));
    expect(actionCalls).toHaveLength(2);
  });

  test('surfaces HTTP 444 as invalid credentials', async () => {
    const { fetch } = createMockFetcher([{ match: '/cgi/cgi_action', status: 444 }]);

    await expect(
      greenwaveValidateConfig({
        fetchImpl: fetch,
        config,
        secrets,
        logger: createSilentLogger(),
      }),
    ).rejects.toThrow(/invalid credentials/);
  });
});
