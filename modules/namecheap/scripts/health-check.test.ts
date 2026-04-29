import { describe, expect, test } from 'bun:test';
import { createMockFetcher, createSilentLogger } from '@celilo/capabilities';
import { namecheapHealthCheck } from './health-check';
import type { NamecheapConfig } from '../celilo/types';

const endpoint = 'https://ddns.test/update';

describe('namecheapHealthCheck', () => {
  test('returns unhealthy when domains list is empty', async () => {
    const { fetch } = createMockFetcher([]);

    const result = await namecheapHealthCheck({
      fetchImpl: fetch,
      endpoint,
      config: { domains: [] } as unknown as NamecheapConfig,
      secrets: { ddns_passwords: '' },
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    expect(result.checks[0].name).toBe('config');
  });

  test('healthy when single domain DDNS password works', async () => {
    const { fetch } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>0</ErrCount><IP>1.2.3.4</IP></response>',
      },
    ]);

    const result = await namecheapHealthCheck({
      fetchImpl: fetch,
      endpoint,
      config: { domains: ['iamtheinternet.org'] } as unknown as NamecheapConfig,
      secrets: { ddns_passwords: JSON.stringify({ 'iamtheinternet.org': 'pw' }) },
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('healthy');
    expect(result.checks).toHaveLength(1);
  });

  test('unhealthy when password is rejected', async () => {
    const { fetch } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>1</ErrCount><Err1>Passwords do not match</Err1></response>',
      },
    ]);

    const result = await namecheapHealthCheck({
      fetchImpl: fetch,
      endpoint,
      config: { domains: ['iamtheinternet.org'] } as unknown as NamecheapConfig,
      secrets: { ddns_passwords: JSON.stringify({ 'iamtheinternet.org': 'bad' }) },
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    expect(result.checks[0].status).toBe('fail');
    expect(result.checks[0].message).toContain('Passwords do not match');
  });

  test('fails per-domain check when password is missing from map', async () => {
    const { fetch } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>0</ErrCount><IP>1.2.3.4</IP></response>',
      },
    ]);

    const result = await namecheapHealthCheck({
      fetchImpl: fetch,
      endpoint,
      config: {
        domains: ['iamtheinternet.org', 'other.com'],
      } as unknown as NamecheapConfig,
      secrets: { ddns_passwords: JSON.stringify({ 'iamtheinternet.org': 'pw' }) },
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    const addl = result.checks.find((c) => c.name === 'ddns_other.com');
    expect(addl?.status).toBe('fail');
    expect(addl?.message).toContain('No DDNS password configured');
  });

  test('healthy when every listed domain validates', async () => {
    const { fetch } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>0</ErrCount><IP>1.2.3.4</IP></response>',
      },
    ]);

    const result = await namecheapHealthCheck({
      fetchImpl: fetch,
      endpoint,
      config: {
        domains: ['iamtheinternet.org', 'other.com'],
      } as unknown as NamecheapConfig,
      secrets: {
        ddns_passwords: JSON.stringify({
          'iamtheinternet.org': 'pw',
          'other.com': 'pw2',
        }),
      },
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('healthy');
    expect(result.checks).toHaveLength(2);
  });
});
