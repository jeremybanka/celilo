import { describe, expect, test } from 'bun:test';
import { createMockFetcher, createSilentLogger } from '@celilo/capabilities';
import {
  buildApiUrl,
  buildLoginUrl,
  createTechnitiumDnsInternal,
  deriveZone,
  zonesFromConfig,
} from './dns-internal-functions';
import type { TechnitiumConfig } from '../celilo/types';

const cfg = (over: Partial<TechnitiumConfig>): TechnitiumConfig =>
  ({ hostname: 'dns-int', domain: 'iamtheinternet.org', upstream_dns: '1.1.1.1', ...over }) as TechnitiumConfig;

describe('deriveZone', () => {
  const zones = ['example.net', 'celilo.computer'];

  test('subdomain matches its parent zone', () => {
    expect(deriveZone('www.celilo.computer', zones)).toBe('celilo.computer');
    expect(deriveZone('app.example.net', zones)).toBe('example.net');
  });

  test('apex host matches its own zone', () => {
    expect(deriveZone('celilo.computer', zones)).toBe('celilo.computer');
  });

  test('picks the LONGEST matching suffix', () => {
    // both 'computer' and 'celilo.computer' are suffixes; the longer wins
    expect(deriveZone('a.celilo.computer', ['computer', 'celilo.computer'])).toBe('celilo.computer');
  });

  test('no match returns undefined', () => {
    expect(deriveZone('host.example.org', zones)).toBeUndefined();
  });

  test('a host that merely ends in the zone string but not on a dot boundary does not match', () => {
    // "notexample.net" must NOT match zone "example.net"
    expect(deriveZone('notexample.net', ['example.net'])).toBeUndefined();
  });
});

describe('buildLoginUrl', () => {
  test('percent-encodes password', () => {
    expect(buildLoginUrl('http://10.0.10.5:5380', 'p a&ss!')).toBe(
      'http://10.0.10.5:5380/api/user/login?user=admin&pass=p%20a%26ss!',
    );
  });
});

describe('buildApiUrl', () => {
  test('puts token first in query string', () => {
    const url = buildApiUrl('http://srv', 'zones/records/add', 'TOK', {
      domain: 'www',
      zone: 'example.org',
    });

    expect(url).toBe('http://srv/api/zones/records/add?token=TOK&domain=www&zone=example.org');
  });
});

function loginResponse() {
  return {
    match: '/api/user/login',
    body: { status: 'ok', token: 'T0KEN' },
  };
}

describe('createTechnitiumDnsInternal.registerRecord', () => {
  test('logs in once and reuses the token across multiple calls', async () => {
    const { fetch, calls } = createMockFetcher([
      loginResponse(),
      {
        match: 'zones/records/add',
        body: { status: 'ok' },
      },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.org',
      logger: createSilentLogger(),
    });

    await cap.registerRecord({ host: 'a', type: 'A', value: '1.1.1.1' });
    await cap.registerRecord({ host: 'b', type: 'A', value: '2.2.2.2' });

    const loginCalls = calls.filter((c) => c.url.includes('/api/user/login'));
    expect(loginCalls).toHaveLength(1);
  });

  test('sends correct params including overwrite=true', async () => {
    const { fetch, calls } = createMockFetcher([
      loginResponse(),
      { match: 'zones/records/add', body: { status: 'ok' } },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.org',
      logger: createSilentLogger(),
    });

    await cap.registerRecord({ host: 'api', type: 'A', value: '10.0.0.1' });

    const addCall = calls.find((c) => c.url.includes('zones/records/add'))!;
    expect(addCall.url).toContain('token=T0KEN');
    expect(addCall.url).toContain('domain=api');
    expect(addCall.url).toContain('zone=example.org');
    expect(addCall.url).toContain('type=A');
    expect(addCall.url).toContain('ipAddress=10.0.0.1');
    expect(addCall.url).toContain('overwrite=true');
  });

  test('uses request.zone override when provided', async () => {
    const { fetch, calls } = createMockFetcher([
      loginResponse(),
      { match: 'zones/records/add', body: { status: 'ok' } },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.org',
      logger: createSilentLogger(),
    });

    await cap.registerRecord({ host: 'x', type: 'A', value: '1.1.1.1', zone: 'other.org' });

    const addCall = calls.find((c) => c.url.includes('zones/records/add'))!;
    expect(addCall.url).toContain('zone=other.org');
  });

  test('"already exists" is treated as a no-op', async () => {
    const { fetch } = createMockFetcher([
      loginResponse(),
      {
        match: 'zones/records/add',
        body: { status: 'error', errorMessage: 'Record already exists' },
      },
    ]);
    const logger = createSilentLogger();
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.org',
      logger,
    });

    await cap.registerRecord({ host: 'x', type: 'A', value: '1.1.1.1' });

    expect(logger.messages.some((m) => m.message.includes('Record already exists: x'))).toBe(true);
  });

  test('propagates other API errors', async () => {
    const { fetch } = createMockFetcher([
      loginResponse(),
      {
        match: 'zones/records/add',
        body: { status: 'error', errorMessage: 'Invalid zone' },
      },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.org',
      logger: createSilentLogger(),
    });

    await expect(
      cap.registerRecord({ host: 'x', type: 'A', value: '1.1.1.1' }),
    ).rejects.toThrow(/Invalid zone/);
  });

  test('fails when login returns non-ok status', async () => {
    const { fetch } = createMockFetcher([
      { match: '/api/user/login', status: 401 },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.org',
      logger: createSilentLogger(),
    });

    await expect(
      cap.registerRecord({ host: 'x', type: 'A', value: '1.1.1.1' }),
    ).rejects.toThrow(/HTTP 401/);
  });

  test('fails when login returns status !== ok', async () => {
    const { fetch } = createMockFetcher([
      { match: '/api/user/login', body: { status: 'error', errorMessage: 'bad pw' } },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.org',
      logger: createSilentLogger(),
    });

    await expect(
      cap.registerRecord({ host: 'x', type: 'A', value: '1.1.1.1' }),
    ).rejects.toThrow(/bad pw/);
  });
});

describe('createTechnitiumDnsInternal zone resolution', () => {
  test('derives the zone by longest-suffix match when zones are configured', async () => {
    const { fetch, calls } = createMockFetcher([
      loginResponse(),
      { match: 'zones/records/add', body: { status: 'ok' } },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: undefined,
      zones: ['example.net', 'celilo.computer'],
      logger: createSilentLogger(),
    });

    await cap.registerRecord({ host: 'www.celilo.computer', type: 'A', value: '10.0.0.1' });

    const addCall = calls.find((c) => c.url.includes('zones/records/add'))!;
    expect(addCall.url).toContain('zone=celilo.computer');
    expect(addCall.url).toContain('domain=www.celilo.computer');
  });

  test('explicit request.zone overrides suffix derivation', async () => {
    const { fetch, calls } = createMockFetcher([
      loginResponse(),
      { match: 'zones/records/add', body: { status: 'ok' } },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: undefined,
      zones: ['example.net', 'celilo.computer'],
      logger: createSilentLogger(),
    });

    await cap.registerRecord({
      host: 'www.celilo.computer',
      type: 'A',
      value: '10.0.0.1',
      zone: 'example.net',
    });

    const addCall = calls.find((c) => c.url.includes('zones/records/add'))!;
    expect(addCall.url).toContain('zone=example.net');
  });

  test('a host matching no configured zone throws a clear error', async () => {
    const { fetch } = createMockFetcher([loginResponse()]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: undefined,
      zones: ['example.net'],
      logger: createSilentLogger(),
    });

    await expect(
      cap.registerRecord({ host: 'www.celilo.computer', type: 'A', value: '1.1.1.1' }),
    ).rejects.toThrow(/No internal zone matches host/);
  });

  test('falls back to defaultZone when no zones are configured (single-zone mode)', async () => {
    const { fetch, calls } = createMockFetcher([
      loginResponse(),
      { match: 'zones/records/add', body: { status: 'ok' } },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.org',
      logger: createSilentLogger(),
    });

    await cap.registerRecord({ host: 'anything', type: 'A', value: '1.1.1.1' });

    const addCall = calls.find((c) => c.url.includes('zones/records/add'))!;
    expect(addCall.url).toContain('zone=example.org');
  });
});

describe('createTechnitiumDnsInternal.deleteRecord', () => {
  test('sends delete params without overwrite', async () => {
    const { fetch, calls } = createMockFetcher([
      loginResponse(),
      { match: 'zones/records/delete', body: { status: 'ok' } },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.org',
      logger: createSilentLogger(),
    });

    await cap.deleteRecord({ host: 'x', type: 'A', value: '1.1.1.1' });

    const delCall = calls.find((c) => c.url.includes('zones/records/delete'))!;
    expect(delCall.url).toContain('domain=x');
    expect(delCall.url).toContain('ipAddress=1.1.1.1');
    expect(delCall.url).not.toContain('overwrite=');
  });

  test('"was not found" is treated as a no-op', async () => {
    const { fetch } = createMockFetcher([
      loginResponse(),
      {
        match: 'zones/records/delete',
        body: { status: 'error', errorMessage: 'Record was not found' },
      },
    ]);
    const logger = createSilentLogger();
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.org',
      logger,
    });

    await cap.deleteRecord({ host: 'x', type: 'A', value: '1.1.1.1' });

    expect(logger.messages.some((m) => m.message.includes('Record already gone: x'))).toBe(true);
  });
});

describe('zonesFromConfig', () => {
  test('returns the single primary domain when no managed_domains', () => {
    expect(zonesFromConfig(cfg({ domain: 'iamtheinternet.org' }))).toEqual(['iamtheinternet.org']);
  });

  test('unions domain with managed_domains (array), deduped, order-stable', () => {
    const zones = zonesFromConfig(
      cfg({ domain: 'iamtheinternet.org', managed_domains: ['iamtheinternet.org', 'celilo.computer'] }),
    );
    expect(zones).toEqual(['iamtheinternet.org', 'celilo.computer']);
  });

  test('coerces a JSON-string managed_domains (ISS-0006 storage path)', () => {
    const zones = zonesFromConfig(
      cfg({ domain: 'iamtheinternet.org', managed_domains: '["celilo.computer"]' as unknown as string[] }),
    );
    expect(zones).toEqual(['iamtheinternet.org', 'celilo.computer']);
  });

  test('ignores absent/garbage managed_domains', () => {
    expect(zonesFromConfig(cfg({ domain: 'a.org', managed_domains: undefined }))).toEqual(['a.org']);
    expect(zonesFromConfig(cfg({ domain: 'a.org', managed_domains: 'not-json' as unknown as string[] }))).toEqual(['a.org']);
  });
});
