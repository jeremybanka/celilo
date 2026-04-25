import { beforeEach, describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type {
  DnsInternalCapability,
  DnsRegistrarCapability,
  ExposeServiceRequest,
  ExposeServiceResult,
  FirewallCapability,
  HookResult,
} from '@celilo/capabilities';
import { caddySetupNetwork } from './setup-network';
import type { CaddyConfig } from '../celilo/types';

const baseConfig = {
  hostname: 'www',
  primary_domain: 'iamtheinternet.org',
  acme_email: 'admin@iamtheinternet.org',
  acme_ca: '',
  target_ip: '10.0.20.5',
} as unknown as CaddyConfig;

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
  responses: Record<string, HookResult>,
): DnsRegistrarCapability & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async registerHost({ host }) {
      calls.push(host);
      return (
        responses[host] ?? {
          success: true,
          outputs: { registered_ip: 'auto' },
          duration: 0,
        }
      );
    },
  };
}

function makeDnsInternal(opts: { failPrimary?: boolean; failApex?: boolean } = {}): DnsInternalCapability & {
  calls: Array<{ host: string; type: string; value: string }>;
} {
  const calls: Array<{ host: string; type: string; value: string }> = [];
  return {
    calls,
    async registerRecord(req) {
      calls.push({ host: req.host, type: req.type, value: req.value });
      if (opts.failPrimary && req.host.startsWith('www.')) throw new Error('primary failed');
      if (opts.failApex && !req.host.startsWith('www.')) throw new Error('apex failed');
    },
    async deleteRecord() {},
  };
}

describe('caddySetupNetwork', () => {
  let logger: ReturnType<typeof createSilentLogger>;

  beforeEach(() => {
    logger = createSilentLogger();
  });

  test('throws when firewall capability is missing', async () => {
    await expect(
      caddySetupNetwork({ config: baseConfig, logger, capabilities: {} }),
    ).rejects.toThrow(/firewall capability not available/);
  });

  test('throws when container IP cannot be resolved', async () => {
    const firewall = makeFirewall({ externalIp: '1.2.3.4', natIp: '10.0.0.1' });
    const config = { ...baseConfig, target_ip: '' } as unknown as CaddyConfig;

    await expect(
      caddySetupNetwork({ config, logger, capabilities: { firewall } }),
    ).rejects.toThrow(/no container IP found/);
  });

  test('strips CIDR from target_ip when exposing service', async () => {
    const firewall = makeFirewall({ externalIp: '1.2.3.4', natIp: '10.0.0.1' });
    const config = { ...baseConfig, target_ip: '10.0.20.5/24' } as unknown as CaddyConfig;

    await caddySetupNetwork({ config, logger, capabilities: { firewall } });

    expect(firewall.exposeCalls).toHaveLength(1);
    expect(firewall.exposeCalls[0].internalIp).toBe('10.0.20.5');
    expect(firewall.exposeCalls[0].ports).toEqual([80, 443]);
    expect(firewall.exposeCalls[0].protocol).toBe('TCP');
  });

  test('returns publicIp from firewall as the captured secret', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.0.1' });

    const result = await caddySetupNetwork({
      config: baseConfig,
      logger,
      capabilities: { firewall },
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
      caddySetupNetwork({ config: baseConfig, logger, capabilities: { firewall } }),
    ).rejects.toThrow(/Port exposure failed: port busy/);
  });

  test('registers both hostname and apex via dns_registrar when available', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.0.1' });
    const dns_registrar = makeDnsRegistrar({});

    await caddySetupNetwork({
      config: baseConfig,
      logger,
      capabilities: { firewall, dns_registrar },
    });

    expect(dns_registrar.calls).toEqual(['www', '@']);
  });

  test('hard-fails when primary dns_registrar registration fails', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.0.1' });
    const dns_registrar = makeDnsRegistrar({
      www: { success: false, outputs: {}, error: 'quota', duration: 0 },
    });

    await expect(
      caddySetupNetwork({
        config: baseConfig,
        logger,
        capabilities: { firewall, dns_registrar },
      }),
    ).rejects.toThrow(/DNS registration failed: quota/);
  });

  test('apex dns_registrar failure is non-fatal', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.0.1' });
    const dns_registrar = makeDnsRegistrar({
      '@': { success: false, outputs: {}, error: 'apex denied', duration: 0 },
    });

    const result = await caddySetupNetwork({
      config: baseConfig,
      logger,
      capabilities: { firewall, dns_registrar },
    });

    expect(result.public_ip).toBe('203.0.113.7');
    expect(logger.messages.some((m) => m.level === 'warn' && m.message.includes('Apex DNS'))).toBe(
      true,
    );
  });

  test('warns and skips DNS registration when dns_registrar missing', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.0.1' });

    await caddySetupNetwork({
      config: baseConfig,
      logger,
      capabilities: { firewall },
    });

    expect(logger.messages.some((m) => m.message.includes('dns_registrar capability not available'))).toBe(true);
  });

  test('registers internal A records for both hostname and apex when dns_internal present', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.10.5' });
    const dns_internal = makeDnsInternal();

    await caddySetupNetwork({
      config: baseConfig,
      logger,
      capabilities: { firewall, dns_internal },
    });

    expect(dns_internal.calls).toEqual([
      { host: 'www.iamtheinternet.org', type: 'A', value: '10.0.10.5' },
      { host: 'iamtheinternet.org', type: 'A', value: '10.0.10.5' },
    ]);
  });

  test('internal DNS failures are non-fatal and logged as warnings', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.10.5' });
    const dns_internal = makeDnsInternal({ failPrimary: true, failApex: true });

    const result = await caddySetupNetwork({
      config: baseConfig,
      logger,
      capabilities: { firewall, dns_internal },
    });

    expect(result.public_ip).toBe('203.0.113.7');
    const warns = logger.messages.filter((m) => m.level === 'warn');
    expect(warns.length).toBeGreaterThanOrEqual(2);
  });

  test('skips internal DNS when primary_domain missing', async () => {
    const firewall = makeFirewall({ externalIp: '203.0.113.7', natIp: '10.0.10.5' });
    const dns_internal = makeDnsInternal();
    const config = { ...baseConfig, primary_domain: '' } as unknown as CaddyConfig;

    await caddySetupNetwork({
      config,
      logger,
      capabilities: { firewall, dns_internal },
    });

    expect(dns_internal.calls).toEqual([]);
  });
});
