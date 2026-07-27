import { beforeEach, describe, expect, test } from 'bun:test';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import type {
  DeployedSystem,
  DnsInternalCapability,
  DnsRegistrarCapability,
  ExposeServiceRequest,
  ExposeServiceResult,
  FirewallCapability,
  HookResult,
} from '@celilo/capabilities';
import type { CaddyConfig } from '../celilo/types';
import { buildCertExistsCommand, caddySetupNetwork } from './setup-network';

/** A runner where every ssh (the Caddyfile converge) succeeds. */
function okRunner() {
  return createMockRunner([
    { match: /^ssh /, result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
  ]).run;
}

function setup<T extends Record<string, unknown>>(extra: T = {} as T) {
  return {
    run: okRunner(),
    pollIntervalMs: 0,
    acmeTimeoutMs: 0, // skip the ACME poll loop entirely
    ...extra,
  };
}

const baseConfig = {
  hostname: 'caddy-lxc',
  hostnames: ['www.iamtheinternet.org', 'iamtheinternet.org'],
  acme_email: 'admin@iamtheinternet.org',
  acme_ca: '',
} as unknown as CaddyConfig;

const baseSystems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'caddy-lxc',
    ipv4_address: '10.0.20.5',
    zone: 'app',
    infrastructure: { type: 'container_service' },
  },
];

function makeFirewall(result: ExposeServiceResult): FirewallCapability & {
  exposeCalls: ExposeServiceRequest[];
} {
  const exposeCalls: ExposeServiceRequest[] = [];
  return {
    exposeCalls,
    async exposeService(req) {
      exposeCalls.push(req);
      return result;
    },
    async unexposeService() {},
    async listExposedServices() {
      return [];
    },
  };
}

function makeDnsRegistrar(
  responses: Record<string, HookResult> = {},
): DnsRegistrarCapability & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async registerHost({ fqdn }) {
      calls.push(fqdn);
      return (
        responses[fqdn] ?? {
          success: true,
          outputs: { registered_ip: 'auto' },
          duration: 0,
        }
      );
    },
  };
}

function makeDnsInternal(opts: { failHosts?: string[] } = {}): DnsInternalCapability & {
  calls: Array<{ host: string; type: string; value: string }>;
} {
  const calls: Array<{ host: string; type: string; value: string }> = [];
  const failSet = new Set(opts.failHosts ?? []);
  return {
    calls,
    async registerRecord(req) {
      calls.push({ host: req.host, type: req.type, value: req.value });
      if (failSet.has(req.host)) throw new Error(`${req.host} failed`);
    },
    async deleteRecord() {},
  };
}

describe('buildCertExistsCommand', () => {
  test('uses ~caddy so the path works across distros', () => {
    // Caddy's apt package puts the data dir at $HOME/.local/share/caddy/.
    // $HOME resolves to /var/lib/caddy on some Debian setups and
    // /home/caddy on recent Ubuntu builds. Hardcoding either side
    // produces the silent ACME-timeout we hit in production: the
    // poll never finds the cert because it's at the other path,
    // and (until the timeout-as-error fix) the deploy reported
    // VERIFIED with broken TLS. ~caddy lets the remote shell
    // resolve the right home dir.
    const cmd = buildCertExistsCommand('auth.example.net');
    expect(cmd).toContain('~caddy/.local/share/caddy/certificates/');
    expect(cmd).not.toContain('/var/lib/caddy/');
    expect(cmd).not.toContain('/home/caddy/');
  });

  test('matches per-hostname directory and filename', () => {
    const cmd = buildCertExistsCommand('foo.example.com');
    expect(cmd).toContain('/foo.example.com/foo.example.com.crt');
  });
});

describe('caddySetupNetwork', () => {
  let logger: ReturnType<typeof createSilentLogger>;

  beforeEach(() => {
    logger = createSilentLogger();
  });

  test('throws when firewall capability is missing', async () => {
    await expect(
      caddySetupNetwork({ config: baseConfig, systems: baseSystems, logger, capabilities: {} }),
    ).rejects.toThrow(/firewall capability not available/);
  });

  test('throws when no system deployed', async () => {
    const firewall = makeFirewall({ externalIp: '1.2.3.4', natIp: '10.0.0.1' });

    await expect(
      caddySetupNetwork({ config: baseConfig, systems: [], logger, capabilities: { firewall } }),
    ).rejects.toThrow(/No deployed system found/);
  });

  test('throws when there are no routes and no extra hostnames', async () => {
    const firewall = makeFirewall({ externalIp: '1.2.3.4', natIp: '10.0.0.1' });
    const config = { ...baseConfig, hostnames: [] } as unknown as CaddyConfig;

    await expect(
      caddySetupNetwork({
        config,
        routes: [],
        systems: baseSystems,
        logger,
        capabilities: { firewall },
      }),
    ).rejects.toThrow(/no served hostnames/);
  });

  test('uses the deployed system ipv4_address when exposing service', async () => {
    const firewall = makeFirewall({ externalIp: '1.2.3.4', natIp: '10.0.0.1' });

    await caddySetupNetwork({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: { firewall },
      ...setup(),
    });

    expect(firewall.exposeCalls).toHaveLength(1);
    expect(firewall.exposeCalls[0].internalIp).toBe('10.0.20.5');
    expect(firewall.exposeCalls[0].ports).toEqual([80, 443]);
    expect(firewall.exposeCalls[0].protocol).toBe('TCP');
  });

  test('returns publicIp from firewall as the captured secret', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.0.1' });

    const result = await caddySetupNetwork({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: { firewall },
      ...setup(),
    });

    expect(result).toEqual({ public_ip: '203.0.113.7' });
  });

  test('wraps firewall failure in a helpful error message', async () => {
    const firewall: FirewallCapability = {
      async exposeService() {
        throw new Error('port busy');
      },
      async unexposeService() {},
      async listExposedServices() {
        return [];
      },
    };

    await expect(
      caddySetupNetwork({
        config: baseConfig,
        systems: baseSystems,
        logger,
        capabilities: { firewall },
      }),
    ).rejects.toThrow(/Port exposure failed: port busy/);
  });

  test('calls dns_registrar.registerHost once per configured hostname', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.0.1' });
    const dns_registrar = makeDnsRegistrar();
    const config = {
      ...baseConfig,
      hostnames: ['www.iamtheinternet.org', 'celilo.computer', 'auth.iamtheinternet.org'],
    } as unknown as CaddyConfig;

    await caddySetupNetwork({
      config,
      systems: baseSystems,
      logger,
      capabilities: { firewall, dns_registrar },
      ...setup(),
    });

    expect(dns_registrar.calls).toEqual([
      'www.iamtheinternet.org',
      'celilo.computer',
      'auth.iamtheinternet.org',
    ]);
  });

  test('hard-fails when any hostname registration fails', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.0.1' });
    const dns_registrar = makeDnsRegistrar({
      'iamtheinternet.org': { success: false, outputs: {}, error: 'quota', duration: 0 },
    });

    await expect(
      caddySetupNetwork({
        config: baseConfig,
        systems: baseSystems,
        logger,
        capabilities: { firewall, dns_registrar },
        ...setup(),
      }),
    ).rejects.toThrow(/DNS registration failed for iamtheinternet\.org: quota/);
  });

  test('warns and skips DNS registration when dns_registrar missing', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.0.1' });

    await caddySetupNetwork({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: { firewall },
      ...setup(),
    });

    expect(
      logger.messages.some((m) => m.message.includes('dns_registrar capability not available')),
    ).toBe(true);
  });

  test('registers an internal A record at the firewall natIp for every hostname when dns_internal present', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.10.5' });
    const dns_internal = makeDnsInternal();

    await caddySetupNetwork({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: { firewall, dns_internal },
      ...setup(),
    });

    // The shared internal resolver serves the operator's UNMANAGED LAN devices,
    // which reach caddy only through the firewall's NAT ingress — so the record
    // value is the firewall natIp (10.0.10.5), NOT caddy's own host IP
    // (baseSystems ipv4_address 10.0.20.5, which the LAN can't route to). This
    // is the ISS-0094 fix; managed 10-net systems don't use this resolver for
    // caddy-fronted names (ISS-0095).
    expect(dns_internal.calls).toEqual([
      { host: 'www.iamtheinternet.org', type: 'A', value: '10.0.10.5' },
      { host: 'iamtheinternet.org', type: 'A', value: '10.0.10.5' },
    ]);
  });

  test('internal DNS failures are non-fatal and logged as warnings', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.10.5' });
    const dns_internal = makeDnsInternal({
      failHosts: ['www.iamtheinternet.org', 'iamtheinternet.org'],
    });

    const result = await caddySetupNetwork({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: { firewall, dns_internal },
      ...setup(),
    });

    if (typeof result !== 'object' || result === null) {
      throw new Error('expected caddySetupNetwork to return an output object');
    }
    expect(result.public_ip).toBe('203.0.113.7');
    const warns = logger.messages.filter((m) => m.level === 'warn');
    expect(warns.length).toBeGreaterThanOrEqual(2);
  });

  test('throws loudly on ACME timeout when the public path is NOT wired (genuine failure)', async () => {
    // A cert that times out AND can't validate — the name doesn't resolve on the
    // caddy host — is a genuine wiring failure (D2): caddy would land in VERIFIED
    // while https://<host>/ returned a TLS internal_error. Must stay loud.
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.0.1' });
    // Cert present ONLY for www; iamtheinternet.org's cert-check returns empty →
    // pending → timeout. `getent` fails → hostname doesn't resolve → NOT wired.
    const runner = createMockRunner([
      {
        match: 'www.iamtheinternet.org/www.iamtheinternet.org.crt',
        result: { ok: true, stdout: '/var/lib/caddy/.../www.crt', stderr: '' },
      },
      { match: '.crt', result: { ok: true, stdout: '', stderr: '' } },
      { match: 'getent', result: { ok: false, stdout: '', stderr: 'not found' } },
      { match: /^ssh /, result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    ]);

    await expect(
      caddySetupNetwork({
        config: baseConfig,
        systems: baseSystems,
        logger,
        capabilities: { firewall },
        run: runner.run,
        pollIntervalMs: 0,
        acmeTimeoutMs: 1, // sub-millisecond budget — first poll then timeout
      }),
    ).rejects.toThrow(/public path is NOT wired for: .*iamtheinternet\.org/);
  });

  test('does NOT fail on ACME timeout while certs are still converging (M2)', async () => {
    // First deploy on a new hostname: the public path IS wired (name resolves,
    // caddy is serving :80/:443) but the cert hasn't landed within the budget.
    // This must NOT fail the deploy — it's normal convergence, distinct from
    // 'unhealthy'. Caddy finishes ACME in the background.
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.0.1' });
    const runner = createMockRunner([
      {
        match: 'www.iamtheinternet.org/www.iamtheinternet.org.crt',
        result: { ok: true, stdout: '/var/lib/caddy/.../www.crt', stderr: '' },
      },
      { match: '.crt', result: { ok: true, stdout: '', stderr: '' } },
      // getent resolves; ss shows a :443 listener → public path is wired.
      { match: 'getent', result: { ok: true, stdout: 'iamtheinternet.org 203.0.113.7', stderr: '' } },
      {
        match: 'ss -tlnp',
        result: { ok: true, stdout: 'LISTEN 0 4096 *:443 *:*', stderr: '' },
      },
      { match: 'journalctl', result: { ok: true, stdout: 'obtaining certificate', stderr: '' } },
      { match: /^ssh /, result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    ]);

    const result = await caddySetupNetwork({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: { firewall },
      run: runner.run,
      pollIntervalMs: 0,
      acmeTimeoutMs: 1,
    });

    if (typeof result !== 'object' || result === null) {
      throw new Error('expected caddySetupNetwork to return an output object');
    }
    expect(result.public_ip).toBe('203.0.113.7');
    const convergingWarn = logger.messages.find(
      (m) => m.level === 'warn' && m.message.includes('still converging'),
    );
    expect(convergingWarn).toBeDefined();
  });

  test('re-throws MissingProviderInputError unchanged for the framework to catch', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.0.1' });
    class FakeMpie extends Error {
      providerModuleId = 'namecheap';
      ensureId = 'managed_domain';
      value = 'celilo.computer';
      constructor() {
        super('missing managed_domain');
        this.name = 'MissingProviderInputError';
      }
    }
    const dns_registrar: DnsRegistrarCapability = {
      async registerHost() {
        throw new FakeMpie();
      },
    };

    await expect(
      caddySetupNetwork({
        config: baseConfig,
        systems: baseSystems,
        logger,
        capabilities: { firewall, dns_registrar },
        ...setup(),
      }),
    ).rejects.toBeInstanceOf(FakeMpie);
  });
});
