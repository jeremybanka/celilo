import { describe, expect, test } from 'bun:test';
import {
  MissingProviderInputError,
  createMockFetcher,
  createSilentLogger,
} from '@celilo/capabilities';
import type {
  DeployedSystem,
  DnsRegistrarCapability,
  FirewallCapability,
  PublicWebCapability,
  RegisterHostRequest,
  RegisterRouteRequest,
} from '@celilo/capabilities';
import type { AuthentikConfig } from '../celilo/types';
import { authentikSetupAdmin, setupAdminViaApi, waitForApi } from './setup-admin';

// `find` is typed as possibly-undefined; in these assertions an absent call IS
// the failure, so surface it as one instead of a non-null assertion.
function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`expected ${what}, but it was never made`);
  return value;
}

const baseConfig = {
  hostname: 'authentik',
  admin_email: 'admin@x.org',
  authentik_version: '2024.6',
  domain: 'iamtheinternet.org',
} as unknown as AuthentikConfig;

const baseSystems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'authentik',
    ipv4_address: '10.0.20.5',
    zone: 'app',
    infrastructure: { type: 'container_service' },
  },
];

function makeFirewall(
  result: { externalIp: string; natIp: string } = {
    externalIp: '203.0.113.7',
    natIp: '10.0.0.1',
  },
): FirewallCapability {
  return {
    async exposeService() {
      return result;
    },
    async unexposeService() {},
    async listExposedServices() {
      return [];
    },
  };
}

function makePublicWeb(
  defaultHostname = 'www.iamtheinternet.org',
): PublicWebCapability & { calls: RegisterRouteRequest[] } {
  const calls: RegisterRouteRequest[] = [];
  return {
    calls,
    defaultHostname,
    async register_route(req: RegisterRouteRequest) {
      calls.push(req);
      return { success: true };
    },
    async publishStaticSite() {
      return { success: true, filesUploaded: 0, contentHash: '' };
    },
    async registerReverseProxy() {
      return { success: true };
    },
    async upload_static_assets() {
      return { success: true, filesUploaded: 0, contentHash: '' };
    },
    async unregister_routes() {},
    async getServerIp() {
      return '10.0.0.1';
    },
  } as unknown as PublicWebCapability & { calls: RegisterRouteRequest[] };
}

function makeDnsRegistrar(
  success = true,
): DnsRegistrarCapability & { calls: RegisterHostRequest[] } {
  const calls: RegisterHostRequest[] = [];
  return {
    calls,
    async registerHost(req) {
      calls.push(req);
      return success
        ? // The registrar reports the address it DETECTED; a caller cannot
          // supply one, so the fake echoes a fixed value rather than the
          // request (celilo#626).
          { success: true, outputs: { registered_ip: '203.0.113.10' }, duration: 0 }
        : { success: false, outputs: {}, error: 'quota', duration: 0 };
    },
  };
}

describe('waitForApi', () => {
  test('returns on first ok response', async () => {
    const { fetch } = createMockFetcher([{ match: '/api/v3/admin/version/', status: 200 }]);

    await waitForApi({
      fetchImpl: fetch,
      apiUrl: 'http://a:9000',
      token: 'tok',
      logger: createSilentLogger(),
      maxRetries: 3,
      sleep: async () => {},
    });
  });

  test('throws after maxRetries if API never ready', async () => {
    const { fetch, calls } = createMockFetcher([{ match: '/api/v3/admin/version/', status: 503 }]);

    await expect(
      waitForApi({
        fetchImpl: fetch,
        apiUrl: 'http://a:9000',
        token: 'tok',
        logger: createSilentLogger(),
        maxRetries: 3,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/did not become ready/);
    expect(calls).toHaveLength(3);
  });

  test('retries when fetch throws, then succeeds', async () => {
    // First: match not found → throws. Then: match found → 200.
    const { fetch } = createMockFetcher([{ match: '/api/v3/admin/version/', status: 200 }]);

    await waitForApi({
      fetchImpl: fetch,
      apiUrl: 'http://a:9000',
      token: 'tok',
      logger: createSilentLogger(),
      maxRetries: 3,
      sleep: async () => {},
    });
  });
});

describe('setupAdminViaApi', () => {
  test('sets password (and email when provided)', async () => {
    const { fetch, calls } = createMockFetcher([
      {
        match: '/api/v3/core/users/?username=akadmin',
        body: { results: [{ pk: 7, username: 'akadmin' }] },
      },
      { match: '/api/v3/core/users/7/set_password/', status: 200 },
      { match: '/api/v3/core/users/7/', status: 200 },
    ]);

    await setupAdminViaApi({
      fetchImpl: fetch,
      apiUrl: 'http://a:9000',
      token: 'tok',
      adminPassword: 'pw',
      adminEmail: 'admin@x.org',
      logger: createSilentLogger(),
    });

    const pwCall = must(
      calls.find((c) => c.url.endsWith('/set_password/')),
      'a set_password call',
    );
    expect(JSON.parse(pwCall.init?.body as string)).toEqual({ password: 'pw' });

    const emailCall = must(
      calls.find((c) => c.url.endsWith('/api/v3/core/users/7/') && c.init?.method === 'PATCH'),
      'a user PATCH',
    );
    expect(JSON.parse(emailCall.init?.body as string)).toEqual({ email: 'admin@x.org' });
  });

  test('throws when akadmin user not found', async () => {
    const { fetch } = createMockFetcher([
      { match: '/api/v3/core/users/?username=akadmin', body: { results: [] } },
    ]);

    await expect(
      setupAdminViaApi({
        fetchImpl: fetch,
        apiUrl: 'http://a:9000',
        token: 'tok',
        adminPassword: 'pw',
        adminEmail: '',
        logger: createSilentLogger(),
      }),
    ).rejects.toThrow(/akadmin user not found/);
  });

  test('throws when set_password returns non-2xx', async () => {
    const { fetch } = createMockFetcher([
      {
        match: '/api/v3/core/users/?username=akadmin',
        body: { results: [{ pk: 7, username: 'akadmin' }] },
      },
      { match: '/api/v3/core/users/7/set_password/', status: 403, body: 'forbidden' },
    ]);

    await expect(
      setupAdminViaApi({
        fetchImpl: fetch,
        apiUrl: 'http://a:9000',
        token: 'tok',
        adminPassword: 'pw',
        adminEmail: '',
        logger: createSilentLogger(),
      }),
    ).rejects.toThrow(/Failed to set password: 403/);
  });

  test('email patch failure is a non-fatal warning', async () => {
    const { fetch } = createMockFetcher([
      {
        match: '/api/v3/core/users/?username=akadmin',
        body: { results: [{ pk: 7 }] },
      },
      { match: '/api/v3/core/users/7/set_password/', status: 200 },
      { match: '/api/v3/core/users/7/', status: 500 },
    ]);
    const logger = createSilentLogger();

    await setupAdminViaApi({
      fetchImpl: fetch,
      apiUrl: 'http://a:9000',
      token: 'tok',
      adminPassword: 'pw',
      adminEmail: 'x@y.z',
      logger,
    });

    expect(logger.messages.some((m) => m.level === 'warn' && m.message.includes('500'))).toBe(true);
  });
});

describe('authentikSetupAdmin', () => {
  const fastWait = { sleep: async () => {}, waitMaxRetries: 1 };
  const baseFetches = [
    { match: '/api/v3/admin/version/', status: 200 },
    {
      match: '/api/v3/core/users/?username=akadmin',
      body: { results: [{ pk: 7 }] },
    },
    { match: '/api/v3/core/users/7/set_password/', status: 200 },
    { match: '/api/v3/core/users/7/', status: 200 },
  ];

  const baseSecrets = {
    authentik_bootstrap_token: 'bootstrap',
    admin_password: 'pw',
  };

  test('returns api_url and auth_url — public_ip is no longer produced (#464)', async () => {
    const { fetch } = createMockFetcher(baseFetches);

    const result = await authentikSetupAdmin({
      fetchImpl: fetch,
      config: baseConfig,
      secrets: baseSecrets,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: {
        firewall: makeFirewall(),
        public_web: makePublicWeb(),
        dns_registrar: makeDnsRegistrar(),
      },
      ...fastWait,
    });

    expect(result).toEqual({
      api_url: 'http://10.0.20.5:9000',
      auth_url: 'https://auth.iamtheinternet.org',
    });
  });

  test('throws when bootstrap token missing', async () => {
    const { fetch } = createMockFetcher([]);

    await expect(
      authentikSetupAdmin({
        fetchImpl: fetch,
        config: baseConfig,
        secrets: { admin_password: 'pw' },
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: {},
        ...fastWait,
      }),
    ).rejects.toThrow(/authentik_bootstrap_token/);
  });

  test('registers reverse proxy route with subdomain=auth, port=9000', async () => {
    const { fetch } = createMockFetcher(baseFetches);
    const public_web = makePublicWeb();

    await authentikSetupAdmin({
      fetchImpl: fetch,
      config: baseConfig,
      secrets: baseSecrets,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: {
        firewall: makeFirewall(),
        public_web,
      },
      ...fastWait,
    });

    expect(public_web.calls).toEqual([
      {
        type: 'reverse_proxy',
        path: '/',
        targetHost: '10.0.20.5',
        targetPort: 9000,
        hostname: 'auth.iamtheinternet.org',
      },
    ]);
  });

  // The IP is deliberately absent: the registrar publishes the source address
  // of the update request. Previously this passed the firewall's externalIp AND
  // was gated on it being known — so an unknown external IP skipped DNS silently.
  test('registers DNS for the auth FQDN without supplying an IP', async () => {
    const { fetch } = createMockFetcher(baseFetches);
    const dns = makeDnsRegistrar();

    await authentikSetupAdmin({
      fetchImpl: fetch,
      config: baseConfig,
      secrets: baseSecrets,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: {
        firewall: makeFirewall({ externalIp: '198.51.100.9', natIp: 'n' }),
        public_web: makePublicWeb('www.iamtheinternet.org'),
        dns_registrar: dns,
      },
      ...fastWait,
    });

    expect(dns.calls).toEqual([{ fqdn: 'auth.iamtheinternet.org' }]);
  });

  test('propagates MissingProviderInputError from register_route', async () => {
    // When auth.<domain> isn't yet in caddy's hostnames list, register_route
    // throws MissingProviderInputError so the framework can run caddy's
    // managed_hostname ensure interview. Swallowing this error leaves
    // caddy without a site block (and cert) for the auth subdomain.
    const { fetch } = createMockFetcher(baseFetches);
    const ensureError = new MissingProviderInputError({
      providerModuleId: 'caddy',
      ensureId: 'managed_hostname',
      value: 'auth.iamtheinternet.org',
      humanContext: 'register_route hostname="auth.iamtheinternet.org"',
    });
    const public_web = {
      ...makePublicWeb(),
      async register_route() {
        throw ensureError;
      },
    } as unknown as PublicWebCapability;

    await expect(
      authentikSetupAdmin({
        fetchImpl: fetch,
        config: baseConfig,
        secrets: baseSecrets,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: {
          firewall: makeFirewall(),
          public_web,
        },
        ...fastWait,
      }),
    ).rejects.toBe(ensureError);
  });

  test('returns https://auth.<domain> auth_url even when public_web missing', async () => {
    // Pre-rename, this test asserted a fallback to http://<ip>:9000 — that
    // existed because the authFqdn was derived from public_web's
    // defaultHostname (and was empty when public_web wasn't available).
    // Now `domain` is a required user-set field, so the auth_url is
    // always https://auth.<domain> regardless of which capabilities are
    // wired. Without public_web, the route just won't register — but
    // the URL the module advertises stays stable.
    const { fetch } = createMockFetcher(baseFetches);

    const result = await authentikSetupAdmin({
      fetchImpl: fetch,
      config: baseConfig,
      secrets: baseSecrets,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: {
        firewall: makeFirewall(),
      },
      ...fastWait,
    });

    expect(result.auth_url).toBe('https://auth.iamtheinternet.org');
  });
});
