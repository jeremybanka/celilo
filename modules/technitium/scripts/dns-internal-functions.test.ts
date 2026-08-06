import { describe, expect, test } from 'bun:test';
import { createMockFetcher, createSilentLogger } from '@celilo/capabilities';
import type { TechnitiumConfig } from '../celilo/types';
import {
  buildApiUrl,
  buildLoginUrl,
  buildSplitHorizonAppData,
  createTechnitiumDnsInternal,
  deriveZone,
  zonesFromConfig,
} from './dns-internal-functions';

// `find` is typed as possibly-undefined; in these assertions an absent call IS
// the failure, so surface it as one instead of a non-null assertion.
function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`expected ${what}, but it was never made`);
  return value;
}

const cfg = (over: Partial<TechnitiumConfig>): TechnitiumConfig =>
  ({
    hostname: 'dns-int',
    domain: 'iamtheinternet.org',
    upstream_dns: '1.1.1.1',
    ...over,
  }) as TechnitiumConfig;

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
    expect(deriveZone('a.celilo.computer', ['computer', 'celilo.computer'])).toBe(
      'celilo.computer',
    );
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

    const addCall = must(
      calls.find((c) => c.url.includes('zones/records/add')),
      'a records/add call',
    );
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

    const addCall = must(
      calls.find((c) => c.url.includes('zones/records/add')),
      'a records/add call',
    );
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

    await expect(cap.registerRecord({ host: 'x', type: 'A', value: '1.1.1.1' })).rejects.toThrow(
      /Invalid zone/,
    );
  });

  test('fails when login returns non-ok status', async () => {
    const { fetch } = createMockFetcher([{ match: '/api/user/login', status: 401 }]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.org',
      logger: createSilentLogger(),
    });

    await expect(cap.registerRecord({ host: 'x', type: 'A', value: '1.1.1.1' })).rejects.toThrow(
      /HTTP 401/,
    );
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

    await expect(cap.registerRecord({ host: 'x', type: 'A', value: '1.1.1.1' })).rejects.toThrow(
      /bad pw/,
    );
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

    const addCall = must(
      calls.find((c) => c.url.includes('zones/records/add')),
      'a records/add call',
    );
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

    const addCall = must(
      calls.find((c) => c.url.includes('zones/records/add')),
      'a records/add call',
    );
    expect(addCall.url).toContain('zone=example.net');
  });

  test('a host matching no configured zone is served via an on-demand zone (ISS-0029)', async () => {
    const { fetch, calls } = createMockFetcher([
      loginResponse(),
      { match: 'zones/create', body: { status: 'ok' } },
      { match: 'zones/records/add', body: { status: 'ok' } },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: undefined,
      zones: ['example.net'],
      logger: createSilentLogger(),
    });

    // Was: rejected with "No internal zone matches host". Now: creates the
    // celilo.computer split-horizon zone and adds the record.
    await cap.registerRecord({ host: 'www.celilo.computer', type: 'A', value: '1.1.1.1' });

    expect(calls.find((c) => c.url.includes('zones/create'))?.url).toContain(
      'zone=celilo.computer',
    );
    expect(calls.find((c) => c.url.includes('zones/records/add'))?.url).toContain(
      'zone=celilo.computer',
    );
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

    const addCall = must(
      calls.find((c) => c.url.includes('zones/records/add')),
      'a records/add call',
    );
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

    const delCall = must(
      calls.find((c) => c.url.includes('zones/records/delete')),
      'a records/delete call',
    );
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
      cfg({
        domain: 'iamtheinternet.org',
        managed_domains: ['iamtheinternet.org', 'celilo.computer'],
      }),
    );
    expect(zones).toEqual(['iamtheinternet.org', 'celilo.computer']);
  });

  test('coerces a JSON-string managed_domains (ISS-0006 storage path)', () => {
    const zones = zonesFromConfig(
      cfg({
        domain: 'iamtheinternet.org',
        managed_domains: '["celilo.computer"]' as unknown as string[],
      }),
    );
    expect(zones).toEqual(['iamtheinternet.org', 'celilo.computer']);
  });

  test('ignores absent/garbage managed_domains', () => {
    expect(zonesFromConfig(cfg({ domain: 'a.org', managed_domains: undefined }))).toEqual([
      'a.org',
    ]);
    expect(
      zonesFromConfig(cfg({ domain: 'a.org', managed_domains: 'not-json' as unknown as string[] })),
    ).toEqual(['a.org']);
  });
});

describe('createTechnitiumDnsInternal auto-creates zones on demand (ISS-0029)', () => {
  test('creates a Primary split-horizon zone for a host outside the configured zones', async () => {
    const { fetch, calls } = createMockFetcher([
      loginResponse(),
      { match: 'zones/create', body: { status: 'ok' } },
      { match: 'zones/records/add', body: { status: 'ok' } },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.net',
      zones: ['example.net'],
      logger: createSilentLogger(),
    });

    await cap.registerRecord({ host: 'apt.celilo.computer', type: 'A', value: '100.64.0.1' });

    const createCall = calls.find((c) => c.url.includes('zones/create'));
    expect(createCall).toBeDefined();
    expect(createCall?.url).toContain('zone=celilo.computer');
    expect(createCall?.url).toContain('type=Primary');
    const addCall = calls.find((c) => c.url.includes('zones/records/add'));
    expect(addCall?.url).toContain('domain=apt.celilo.computer');
    expect(addCall?.url).toContain('zone=celilo.computer');
  });

  test('does not re-create a derived zone on the second record (idempotent)', async () => {
    const { fetch, calls } = createMockFetcher([
      loginResponse(),
      { match: 'zones/create', body: { status: 'ok' } },
      { match: 'zones/records/add', body: { status: 'ok' } },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.net',
      zones: ['example.net'],
      logger: createSilentLogger(),
    });

    await cap.registerRecord({ host: 'apt.celilo.computer', type: 'A', value: '100.64.0.1' });
    await cap.registerRecord({ host: 'www.celilo.computer', type: 'A', value: '100.64.0.1' });

    const createCalls = calls.filter((c) => c.url.includes('zones/create'));
    expect(createCalls).toHaveLength(1);
  });

  test('does NOT create a zone for a host under an already-configured zone', async () => {
    const { fetch, calls } = createMockFetcher([
      loginResponse(),
      { match: 'zones/records/add', body: { status: 'ok' } },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'example.net',
      zones: ['example.net'],
      logger: createSilentLogger(),
    });

    await cap.registerRecord({ host: 'registry.example.net', type: 'A', value: '10.0.20.12' });

    expect(calls.find((c) => c.url.includes('zones/create'))).toBeUndefined();
  });

  test('single-zone mode (no zones[]) never auto-creates — defaultZone is assumed to exist', async () => {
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

    expect(calls.find((c) => c.url.includes('zones/create'))).toBeUndefined();
  });
});

describe('buildSplitHorizonAppData (ISS-0156)', () => {
  test('protected subnets → caddy IP; gateway /32 + internal subnet + public → natIp; NO "private"', () => {
    const json = buildSplitHorizonAppData(
      [
        { zone: 'dmz', subnet: '10.0.10.0/24' },
        { zone: 'app', subnet: '10.0.20.0/24' },
      ],
      '10.0.10.10', // caddy's dmz IP (in-zone answer)
      '192.168.0.253', // natIp (default)
      ['10.0.10.1', '10.0.20.1'], // firewall zone gateways → natIp
      '192.168.0.0/24', // internal subnet → natIp
    );
    const data = JSON.parse(json);
    expect(data['10.0.10.0/24']).toEqual(['10.0.10.10']);
    expect(data['10.0.20.0/24']).toEqual(['10.0.10.10']);
    expect(data['10.0.10.1/32']).toEqual(['192.168.0.253']);
    expect(data['10.0.20.1/32']).toEqual(['192.168.0.253']);
    expect(data['192.168.0.0/24']).toEqual(['192.168.0.253']);
    expect(data.public).toEqual(['192.168.0.253']);
    // "private" must NOT be present — it shadows the protected 10.x CIDRs.
    expect(data.private).toBeUndefined();
  });

  test('VPN client subnet → caddy IP (in-zone view), not natIp (#275)', () => {
    // WireGuard clients route into the 10-net (they reach the dmz resolver
    // directly), so they get caddy's dmz IP — same as a protected-zone client —
    // not the natIp hairpin. The VPN subnet is just another in-zone ZoneSubnet.
    const json = buildSplitHorizonAppData(
      [
        { zone: 'dmz', subnet: '10.0.10.0/24' },
        { zone: 'control-plane-vpn', subnet: '10.255.255.0/24' },
      ],
      '10.0.10.10', // caddy's dmz IP (in-zone answer)
      '192.168.0.253', // natIp (default)
      [],
      '192.168.0.0/24',
    );
    const data = JSON.parse(json);
    expect(data['10.255.255.0/24']).toEqual(['10.0.10.10']);
    expect(data['10.0.10.0/24']).toEqual(['10.0.10.10']);
    // internal LAN still gets the natIp; the VPN range is NOT lumped with it.
    expect(data['192.168.0.0/24']).toEqual(['192.168.0.253']);
  });

  test('control-plane subnet → caddy IP (in-zone view), not natIp and not absent', () => {
    // The production failure this guards: celilo-mgr on its own management network
    // queried the resolver for a fronted hostname, matched NO view, and got
    // NOERROR with zero records — so the name fell through to public DNS, resolved
    // to the WAN IP, and `apt-get update` died trying to hairpin off it.
    const json = buildSplitHorizonAppData(
      [
        { zone: 'dmz', subnet: '10.0.10.0/24' },
        { zone: 'secure-mgmt', subnet: '10.0.120.0/24' },
      ],
      '10.0.10.10', // caddy's dmz IP (in-zone answer)
      '192.168.0.253', // natIp (default)
      [],
      '192.168.0.0/24',
    );
    const data = JSON.parse(json);
    // Reachable from the control plane, NOT the public/hairpin path.
    expect(data['10.0.120.0/24']).toEqual(['10.0.10.10']);
    // And emphatically present — an absent key is the bug.
    expect(Object.keys(data)).toContain('10.0.120.0/24');
    // Unrelated views are unchanged.
    expect(data['10.0.10.0/24']).toEqual(['10.0.10.10']);
    expect(data['192.168.0.0/24']).toEqual(['192.168.0.253']);
  });

  test('no control-plane subnet configured → no secure-mgmt view (unchanged behaviour)', () => {
    const json = buildSplitHorizonAppData(
      [{ zone: 'dmz', subnet: '10.0.10.0/24' }],
      '10.0.10.10',
      '192.168.0.253',
      [],
      '192.168.0.0/24',
    );
    const data = JSON.parse(json);
    expect(data['10.0.120.0/24']).toBeUndefined();
    expect(data['10.0.10.0/24']).toEqual(['10.0.10.10']);
  });
});

describe('createTechnitiumDnsInternal.registerRecord — split-horizon (ISS-0156)', () => {
  const SUBNETS = [
    { zone: 'dmz', subnet: '10.0.10.0/24' },
    { zone: 'app', subnet: '10.0.20.0/24' },
  ];

  test('fronted host (zoneRoutableValue set) → APP record added + plain A deleted', async () => {
    const { fetch, calls } = createMockFetcher([
      loginResponse(),
      {
        match: 'apps/list',
        body: { status: 'ok', response: { apps: [{ name: 'Split Horizon' }] } },
      },
      { match: 'zones/records/add', body: { status: 'ok' } },
      { match: 'zones/records/delete', body: { status: 'ok' } },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'iamtheinternet.org',
      zoneSubnets: SUBNETS,
      gatewayIps: ['10.0.10.1'],
      logger: createSilentLogger(),
    });

    await cap.registerRecord({
      host: 'www.iamtheinternet.org',
      type: 'A',
      value: '192.168.0.253', // natIp
      zoneRoutableValue: '10.0.10.10', // caddy dmz IP
    } as Parameters<typeof cap.registerRecord>[0]);

    const addApp = calls.find((c) => c.url.includes('zones/records/add'));
    expect(addApp?.url).toContain('type=APP');
    expect(addApp?.url).toMatch(/appName=Split(\+|%20)Horizon/);
    expect(addApp?.url).toContain('SplitHorizon.SimpleAddress');
    expect(decodeURIComponent(addApp?.url ?? '')).toContain('"10.0.10.0/24":["10.0.10.10"]');
    // The plain A is deleted so the APP record answers.
    const delA = calls.find((c) => c.url.includes('zones/records/delete'));
    expect(delA?.url).toContain('type=A');
    expect(delA?.url).toContain('192.168.0.253');
  });

  test('non-fronted host (no zoneRoutableValue) → plain A, no APP record', async () => {
    const { fetch, calls } = createMockFetcher([
      loginResponse(),
      { match: 'zones/records/add', body: { status: 'ok' } },
    ]);
    const cap = createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl: 'http://srv',
      adminPassword: 'pw',
      defaultZone: 'iamtheinternet.org',
      zoneSubnets: SUBNETS,
      logger: createSilentLogger(),
    });

    await cap.registerRecord({ host: 'db.iamtheinternet.org', type: 'A', value: '192.168.0.253' });

    const add = calls.find((c) => c.url.includes('zones/records/add'));
    expect(add?.url).toContain('type=A');
    expect(add?.url).not.toContain('type=APP');
    expect(calls.some((c) => c.url.includes('apps/list'))).toBe(false);
  });
});
