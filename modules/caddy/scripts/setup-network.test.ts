import { beforeEach, describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type {
  DeployedSystem,
  DnsInternalCapability,
  DnsRegistrarCapability,
  ExposeServiceRequest,
  ExposeServiceResult,
  FirewallCapability,
  HookResult,
} from '@celilo/capabilities';
import type { RemoteExec } from './setup-network';
import { buildCertExistsCommand, caddySetupNetwork } from './setup-network';
import type { CaddyConfig } from '../celilo/types';

const noopRemote: RemoteExec = {
  installCaddyfile: () => {},
  reloadCaddy: () => {},
  certExists: () => true, // Pretend ACME finishes immediately.
};

function setup<T extends Record<string, unknown>>(extra: T = {} as T) {
  return {
    remoteExec: noopRemote,
    pollIntervalMs: 0,
    acmeTimeoutMs: 0,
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
      caddySetupNetwork({ config: baseConfig, systems: baseSystems, logger, capabilities: { firewall } }),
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

  test('registers an internal A record for every configured hostname when dns_internal present', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.10.5' });
    const dns_internal = makeDnsInternal();

    await caddySetupNetwork({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: { firewall, dns_internal },
      ...setup(),
    });

    // Internal DNS records point at caddy's OWN IP (baseSystems ipv4_address
    // 10.0.20.5), NOT the firewall NAT IP (10.0.10.5). Internal clients in
    // other zones reach caddy by routing to its real IP through the firewall;
    // they can't hit the firewall's internal NAT IP directly (that only works
    // on a flat single-network homelab). setup-network.ts:239-260 documents
    // this deliberate choice — the firewall's natIp is intentionally ignored
    // here. (The broader caddy-vs-public_web NAT-IP reconciliation is ISS-0029.)
    expect(dns_internal.calls).toEqual([
      { host: 'www.iamtheinternet.org', type: 'A', value: '10.0.20.5' },
      { host: 'iamtheinternet.org', type: 'A', value: '10.0.20.5' },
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

  test('throws when ACME polling times out without acquiring all certs', async () => {
    // The wait loop's purpose is to guarantee downstream consumers see
    // ready certs. Reporting a warning and continuing was a silent
    // failure: caddy would land in VERIFIED while https://<host>/
    // returned a TLS internal_error. Timeout must throw.
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.0.1' });
    const remoteExec: RemoteExec = {
      installCaddyfile: () => {},
      reloadCaddy: () => {},
      certExists: (_host, hostname) => hostname === 'www.iamtheinternet.org',
    };

    await expect(
      caddySetupNetwork({
        config: baseConfig,
        systems: baseSystems,
        logger,
        capabilities: { firewall },
        remoteExec,
        pollIntervalMs: 0,
        acmeTimeoutMs: 1, // sub-millisecond budget — first poll then timeout
      }),
    ).rejects.toThrow(/ACME timed out .* iamtheinternet\.org/);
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
