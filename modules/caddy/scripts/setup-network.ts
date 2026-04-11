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

import { defineHook } from '@conductor/capabilities';
import type { CaddyConfig } from '../conductor/types';

export default defineHook<CaddyConfig, [], ['firewall', 'dns_registrar'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['firewall', 'dns_registrar'],
  handler: async ({ config, logger, capabilities }) => {
    if (!capabilities.firewall) {
      logger.warn('firewall capability not available — skipping port exposure');
      logger.warn('Deploy a firewall module first (e.g., greenwave or iptables)');
      return;
    }

    // Get Caddy container IP (strip CIDR if present). container_ip is
    // injected by the framework at runtime — not in CaddyConfig.
    const looseConfig = config as unknown as Record<string, unknown>;
    const containerIp = String(
      looseConfig.container_ip || looseConfig['ip.primary'] || '',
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
            `DNS registration failed: ${result.error}\n\nRecovery: fix the issue above, then run:\n  conductor module run-hook caddy on_install`,
          );
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(
          `DNS registration failed: ${msg}\n\nRecovery: fix the issue above, then run:\n  conductor module run-hook caddy on_install`,
        );
      }
    } else {
      logger.warn('dns_registrar capability not available — skipping DNS registration');
      logger.warn('Deploy a DNS registrar module first (e.g., namecheap)');
    }

    // Capture public_ip as a secret for downstream tooling.
    return { public_ip: publicIp };
  },
});
