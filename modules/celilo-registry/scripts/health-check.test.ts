import { describe, expect, test } from 'bun:test';
import { createMockFetcher, createSilentLogger } from '@celilo/capabilities';
import {
  evaluateIsitup,
  evaluateSparseConfigBody,
  registryHealthCheck,
  retryFetch,
} from './health-check';
import type { CeliloRegistryConfig } from '../celilo/types';

describe('evaluateSparseConfigBody', () => {
  test('passes when body has dl + api fields', () => {
    const body = JSON.stringify({ dl: 'https://x/dl', api: 'https://x/api' });
    const check = evaluateSparseConfigBody(body, 'https://x/config.json');
    expect(check.status).toBe('pass');
    expect(check.message).toContain('api=https://x/api');
  });

  test('fails when dl is missing', () => {
    const body = JSON.stringify({ api: 'https://x/api' });
    expect(evaluateSparseConfigBody(body, 'url').status).toBe('fail');
  });

  test('fails gracefully on non-JSON body', () => {
    expect(evaluateSparseConfigBody('<html>oops</html>', 'url').status).toBe('fail');
  });
});

describe('evaluateIsitup', () => {
  test('pass when status_code=1 and response_code 2xx', () => {
    const check = evaluateIsitup(
      {
        domain: 'x.com',
        port: 443,
        status_code: 1,
        response_ip: '1.2.3.4',
        response_code: 200,
        response_time: 0.12,
      },
      'x.com',
    );
    expect(check.status).toBe('pass');
  });

  test('fail when response_code 4xx', () => {
    const check = evaluateIsitup(
      {
        domain: 'x.com',
        port: 443,
        status_code: 1,
        response_ip: '1.2.3.4',
        response_code: 404,
        response_time: 0.12,
      },
      'x.com',
    );
    expect(check.status).toBe('fail');
  });

  test('fail when status_code != 1', () => {
    const check = evaluateIsitup(
      {
        domain: 'x.com',
        port: 443,
        status_code: 3,
        response_ip: '',
        response_code: 0,
        response_time: 0,
      },
      'x.com',
    );
    expect(check.status).toBe('fail');
  });
});

describe('retryFetch', () => {
  test('returns on first successful response', async () => {
    const { fetch } = createMockFetcher([
      { match: 'https://x', status: 200, body: 'ok' },
    ]);
    const now = (() => {
      let t = 0;
      return () => {
        t += 10;
        return t;
      };
    })();

    const result = await retryFetch({
      fetchImpl: fetch,
      url: 'https://x',
      totalTimeoutMs: 1_000,
      logger: createSilentLogger(),
      now,
      sleep: async () => {},
    });

    expect(result.ok).toBe(true);
    expect(result.body).toBe('ok');
    expect(result.attempts).toBe(1);
  });

  test('retries until success within timeout', async () => {
    const { fetch } = createMockFetcher([
      { match: 'https://x', status: 502, once: true },
      { match: 'https://x', status: 502, once: true },
      { match: 'https://x', status: 200, body: 'ok' },
    ]);

    // Injected clock: each call returns successively larger timestamps.
    const now = (() => {
      let t = 0;
      return () => {
        t += 1000;
        return t;
      };
    })();

    const result = await retryFetch({
      fetchImpl: fetch,
      url: 'https://x',
      totalTimeoutMs: 30_000,
      logger: createSilentLogger(),
      now,
      sleep: async () => {},
      attemptIntervalMs: 100,
    });

    expect(result.ok).toBe(true);
    expect(result.attempts).toBeGreaterThanOrEqual(3);
  });

  test('gives up after totalTimeoutMs with last failure message', async () => {
    const { fetch } = createMockFetcher([{ match: 'https://x', status: 500 }]);
    let t = 0;
    const now = () => {
      t += 4_000;
      return t;
    };

    const result = await retryFetch({
      fetchImpl: fetch,
      url: 'https://x',
      totalTimeoutMs: 5_000,
      logger: createSilentLogger(),
      now,
      sleep: async () => {},
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain('returned 500');
  });
});

describe('registryHealthCheck', () => {
  test('healthy when internal JSON is valid and isitup reports up', async () => {
    const { fetch } = createMockFetcher([
      {
        match: '/index/config.json',
        status: 200,
        body: JSON.stringify({ dl: 'https://x/dl', api: 'https://x/api' }),
      },
      {
        match: 'isitup.org',
        status: 200,
        body: JSON.stringify({
          domain: 'celilo.computer',
          port: 443,
          status_code: 1,
          response_ip: '1.2.3.4',
          response_code: 200,
          response_time: 0.5,
        }),
      },
    ]);

    const result = await registryHealthCheck({
      fetchImpl: fetch,
      config: {
        hostname: 'registry',
        domain: 'celilo.computer',
        path_prefix: '/registry',
      } as unknown as CeliloRegistryConfig,
      logger: createSilentLogger(),
      sleep: async () => {},
    });

    expect(result.status).toBe('healthy');
    expect(result.checks.map((c) => c.name)).toEqual([
      'internal_http',
      'external_reachability',
    ]);
  });

  test('unhealthy when internal config.json has wrong shape', async () => {
    const { fetch } = createMockFetcher([
      { match: '/index/config.json', status: 200, body: '{}' },
      {
        match: 'isitup.org',
        status: 200,
        body: JSON.stringify({
          domain: 'celilo.computer',
          port: 443,
          status_code: 1,
          response_ip: '1.2.3.4',
          response_code: 200,
          response_time: 0.5,
        }),
      },
    ]);

    const result = await registryHealthCheck({
      fetchImpl: fetch,
      config: {
        hostname: 'registry',
        domain: 'celilo.computer',
        path_prefix: '/registry',
      } as unknown as CeliloRegistryConfig,
      logger: createSilentLogger(),
      sleep: async () => {},
    });

    expect(result.status).toBe('unhealthy');
  });

  // A broken prober says nothing about THIS service. It must not degrade health
  // and must not appear as a check item at all — even a `warn` creates a
  // warning-severity alert, and the route severity floor bottoms out at
  // `warning`, so there is no severity quiet enough to hold it. isitup.org
  // really did return HTTP 522 during the alerting rollout.
  test('healthy when internal passes but isitup is unreachable — undetermined, not bad', async () => {
    const { fetch } = createMockFetcher([
      {
        match: '/index/config.json',
        status: 200,
        body: JSON.stringify({ dl: 'https://x/dl', api: 'https://x/api' }),
      },
      {
        match: 'isitup.org',
        status: 500,
      },
    ]);

    const result = await registryHealthCheck({
      fetchImpl: fetch,
      config: {
        hostname: 'registry',
        domain: 'celilo.computer',
        path_prefix: '/registry',
      } as unknown as CeliloRegistryConfig,
      logger: createSilentLogger(),
      sleep: async () => {},
    });

    expect(result.status).toBe('healthy');
    expect(result.checks.some((c) => c.name === 'external_reachability')).toBe(false);
  });
});
