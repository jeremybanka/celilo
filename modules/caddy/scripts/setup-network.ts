/**
 * Caddy Network Setup Hook (on_install)
 *
 * Runs after Caddy is deployed. Sets up:
 * 1. Port exposure via firewall capability (handles full chain to internet)
 * 2. DNS A record via dns_registrar capability
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'on_install'
 * + framework-managed capability logging.
 *
 * The core logic is exposed as `caddySetupNetwork` so tests can pass in
 * mock capabilities directly.
 */

import { defineHook } from '@celilo/capabilities';
import type {
  DnsInternalCapability,
  DnsRegistrarCapability,
  FirewallCapability,
  HookLogger,
  SecretCapturingHookOutput,
} from '@celilo/capabilities';
import type { CaddyConfig } from '../celilo/types';

export interface CaddySetupNetworkDeps {
  config: CaddyConfig;
  logger: HookLogger;
  capabilities: {
    firewall?: FirewallCapability;
    dns_registrar?: DnsRegistrarCapability;
    dns_internal?: DnsInternalCapability;
  };
}

export async function caddySetupNetwork(
  deps: CaddySetupNetworkDeps,
): Promise<SecretCapturingHookOutput> {
  const { config, logger, capabilities } = deps;

  if (!capabilities.firewall) {
    throw new Error(
      'firewall capability not available — deploy a firewall module first (e.g., greenwave or iptables)',
    );
  }

  const looseConfig = config as unknown as Record<string, unknown>;
  const containerIp = String(
    looseConfig.target_ip || looseConfig['ip.primary'] || '',
  ).split('/')[0];
  if (!containerIp) {
    throw new Error('no container IP found in module config — cannot expose service');
  }

  const hostname = config.hostname || 'www';

  let publicIp: string;
  let natIp: string;
  try {
    const result = await capabilities.firewall.exposeService({
      internalIp: containerIp,
      ports: [80, 443],
      protocol: 'TCP',
      description: 'Caddy HTTPS reverse proxy',
    });
    publicIp = result.externalIp;
    natIp = result.natIp;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Port exposure failed: ${msg}`);
  }

  if (capabilities.dns_registrar) {
    try {
      const result = await capabilities.dns_registrar.registerHost({
        host: hostname,
        ip: publicIp,
      });
      if (result.success) {
        logger.success(
          `DNS registered: ${hostname} → ${result.outputs.registered_ip || publicIp}`,
        );
      } else {
        throw new Error(
          `DNS registration failed: ${result.error}\n\nRecovery: fix the issue above, then run:\n  celilo module run-hook caddy on_install`,
        );
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(
        `DNS registration failed: ${msg}\n\nRecovery: fix the issue above, then run:\n  celilo module run-hook caddy on_install`,
      );
    }

    try {
      const apexResult = await capabilities.dns_registrar.registerHost({
        host: '@',
        ip: publicIp,
      });
      if (apexResult.success) {
        logger.success(`DNS registered: @ → ${apexResult.outputs.registered_ip || publicIp}`);
      } else {
        logger.warn(`Apex DNS registration skipped: ${apexResult.error}`);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`Apex DNS registration failed (non-fatal): ${msg}`);
    }
  } else {
    logger.warn('dns_registrar capability not available — skipping DNS registration');
    logger.warn('Deploy a DNS registrar module first (e.g., namecheap)');
  }

  if (capabilities.dns_internal) {
    const primaryDomain = (config as unknown as Record<string, unknown>).primary_domain as string;
    if (primaryDomain) {
      try {
        await capabilities.dns_internal.registerRecord({
          host: `${hostname}.${primaryDomain}`,
          type: 'A',
          value: natIp,
        });
        logger.success(`Internal DNS registered: ${hostname}.${primaryDomain} → ${natIp}`);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        logger.warn(`Internal DNS registration failed (non-fatal): ${msg}`);
      }

      try {
        await capabilities.dns_internal.registerRecord({
          host: primaryDomain,
          type: 'A',
          value: natIp,
        });
        logger.success(`Internal DNS registered: ${primaryDomain} → ${natIp}`);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        logger.warn(`Internal apex DNS registration failed (non-fatal): ${msg}`);
      }
    }
  }

  return { public_ip: publicIp };
}

export default defineHook<CaddyConfig, [], ['firewall', 'dns_registrar', 'dns_internal'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['firewall', 'dns_registrar', 'dns_internal'],
  handler: async ({ config, logger, capabilities }) =>
    caddySetupNetwork({ config, logger, capabilities }),
});
