import { describe, expect, test } from 'bun:test';
import { createMockFetcher, createSilentLogger } from '@celilo/capabilities';
import type { NamecheapConfig } from '../celilo/types';
import { namecheapHealthCheck } from './health-check';

const endpoint = 'https://ddns.test/update';

// Empty config — namecheap no longer has any user-set config variables;
// the managed-domain list is derived from `Object.keys(ddns_passwords)`.
const noConfig = {} as unknown as NamecheapConfig;

describe('namecheapHealthCheck', () => {
  test('returns unhealthy when ddns_passwords is empty', async () => {
    const { fetch } = createMockFetcher([]);

    const result = await namecheapHealthCheck({
      fetchImpl: fetch,
      endpoint,
      config: noConfig,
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
      config: noConfig,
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
      config: noConfig,
      secrets: { ddns_passwords: JSON.stringify({ 'iamtheinternet.org': 'bad' }) },
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    expect(result.checks[0].status).toBe('fail');
    expect(result.checks[0].message).toContain('Passwords do not match');
  });

  // Removed: 'fails per-domain check when password is missing from map'.
  // That failure mode required an entry in `config.domains` without a
  // matching password key — a state that's structurally impossible now
  // that the domain list is `Object.keys(passwords)`. Every iterated
  // domain has a password by construction.

  test('healthy when every domain in the password map validates', async () => {
    const { fetch } = createMockFetcher([
      {
        match: 'ddns.test/update',
        body: '<response><ErrCount>0</ErrCount><IP>1.2.3.4</IP></response>',
      },
    ]);

    const result = await namecheapHealthCheck({
      fetchImpl: fetch,
      endpoint,
      config: noConfig,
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
