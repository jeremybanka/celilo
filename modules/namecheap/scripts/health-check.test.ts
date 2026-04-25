import { describe, expect, test } from 'bun:test';
import { createMockFetcher, createSilentLogger } from '@celilo/capabilities';
import { namecheapHealthCheck } from './health-check';
import type { NamecheapConfig } from '../celilo/types';

const endpoint = 'https://ddns.test/update';

describe('namecheapHealthCheck', () => {
  test('returns unhealthy when primary domain/password missing', async () => {
    const { fetch } = createMockFetcher([]);

    const result = await namecheapHealthCheck({
      fetchImpl: fetch,
      endpoint,
      config: { primary_domain: '' } as unknown as NamecheapConfig,
      secrets: { ddns_password: '' },
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    expect(result.checks[0].name).toBe('config');
  });

  test('healthy when primary DDNS password works', async () => {
    const { fetch } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>0</ErrCount><IP>1.2.3.4</IP></response>',
      },
    ]);

    const result = await namecheapHealthCheck({
      fetchImpl: fetch,
      endpoint,
      config: { primary_domain: 'iamtheinternet.org' } as unknown as NamecheapConfig,
      secrets: { ddns_password: 'pw' },
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('healthy');
    expect(result.checks).toHaveLength(1);
  });

  test('unhealthy when primary password rejected', async () => {
    const { fetch } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>1</ErrCount><Err1>Passwords do not match</Err1></response>',
      },
    ]);

    const result = await namecheapHealthCheck({
      fetchImpl: fetch,
      endpoint,
      config: { primary_domain: 'iamtheinternet.org' } as unknown as NamecheapConfig,
      secrets: { ddns_password: 'bad' },
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    expect(result.checks[0].status).toBe('fail');
    expect(result.checks[0].message).toContain('Passwords do not match');
  });

  test('fails additional-domain check when password is missing from map', async () => {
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
        primary_domain: 'iamtheinternet.org',
        additional_domains: ['other.com'],
      } as unknown as NamecheapConfig,
      secrets: { ddns_password: 'pw', additional_ddns_passwords: JSON.stringify({}) },
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    const addl = result.checks.find((c) => c.name === 'ddns_other.com');
    expect(addl?.status).toBe('fail');
    expect(addl?.message).toContain('No DDNS password configured');
  });

  test('healthy when both primary and additional domains validate', async () => {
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
        primary_domain: 'iamtheinternet.org',
        additional_domains: ['other.com'],
      } as unknown as NamecheapConfig,
      secrets: {
        ddns_password: 'pw',
        additional_ddns_passwords: JSON.stringify({ 'other.com': 'pw2' }),
      },
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('healthy');
    expect(result.checks).toHaveLength(2);
  });
});
