/**
 * Caddy Network Setup Hook (on_install)
 *
 * Runs after Caddy is deployed. Sets up:
 * 1. Port exposure via firewall capability (handles full chain to internet)
 * 2. DNS A record via dns_registrar capability
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'on_install'
 * + framework-managed capability logging.
 */

import { defineHook } from '@celilo/capabilities';
import type { CaddyConfig } from '../celilo/types';

export default defineHook<CaddyConfig, [], ['firewall', 'dns_registrar', 'dns_internal'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['firewall', 'dns_registrar', 'dns_internal'],
  handler: async ({ config, logger, capabilities }) => {
    if (!capabilities.firewall) {
      logger.warn('firewall capability not available — skipping port exposure');
      logger.warn('Deploy a firewall module first (e.g., greenwave or iptables)');
      return;
    }

    // Get Caddy container IP (strip CIDR if present). target_ip is
    // injected by the framework at runtime — not in CaddyConfig.
    const looseConfig = config as unknown as Record<string, unknown>;
    const containerIp = String(
      looseConfig.target_ip || looseConfig['ip.primary'] || '',
    ).split('/')[0];
    if (!containerIp) {
      logger.warn('No container IP found — cannot expose service');
      return;
    }

    const hostname = config.hostname || 'www';

    // Step 1: Expose service via firewall (handles full chain to internet)
    let publicIp: string;
    try {
      const result = await capabilities.firewall.exposeService({
        internalIp: containerIp,
        ports: [80, 443],
        protocol: 'TCP',
        description: 'Caddy HTTPS reverse proxy',
      });
      publicIp = result.externalIp;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`Port exposure failed: ${msg}`);
    }

    // Step 2: Register DNS A record via dns_registrar capability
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
    } else {
      logger.warn('dns_registrar capability not available — skipping DNS registration');
      logger.warn('Deploy a DNS registrar module first (e.g., namecheap)');
    }

    // Step 3: Register internal split-horizon A record (if Technitium is deployed).
    // Internal machines resolve www/auth to Caddy's DMZ IP directly, bypassing
    // the ISP router which doesn't support hairpin NAT.
    if (capabilities.dns_internal) {
      const primaryDomain = (config as unknown as Record<string, unknown>).primary_domain as string;
      if (primaryDomain) {
        try {
          await capabilities.dns_internal.registerRecord({
            host: `${hostname}.${primaryDomain}`,
            type: 'A',
            value: containerIp,
          });
          logger.success(`Internal DNS registered: ${hostname}.${primaryDomain} → ${containerIp}`);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          logger.warn(`Internal DNS registration failed (non-fatal): ${msg}`);
        }
      }
    }

    // Capture public_ip as a secret for downstream tooling.
    return { public_ip: publicIp };
  },
});
