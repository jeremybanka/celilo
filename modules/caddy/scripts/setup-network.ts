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
      throw new Error(
        'firewall capability not available — deploy a firewall module first (e.g., greenwave or iptables)',
      );
    }

    // Get Caddy container IP (strip CIDR if present). target_ip is
    // injected by the framework at runtime — not in CaddyConfig.
    const looseConfig = config as unknown as Record<string, unknown>;
    const containerIp = String(
      looseConfig.target_ip || looseConfig['ip.primary'] || '',
    ).split('/')[0];
    if (!containerIp) {
      throw new Error('no container IP found in module config — cannot expose service');
    }

    const hostname = config.hostname || 'www';

    // Step 1: Expose service via firewall (handles full chain to internet)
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

      // Also register apex (@) so the bare domain routes to Caddy alongside www.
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

    // Step 3: Register internal split-horizon A records.
    // Uses natIp (the iptables internal-facing address) so users in the internal
    // zone reach Caddy via DNAT rather than hairpin NAT through the ISP router.
    // Registers BOTH the hostname FQDN and the apex so a fetch to either
    // https://hostname.primary_domain or https://primary_domain resolves
    // internally to Caddy.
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

    // Capture public_ip as a secret for downstream tooling.
    return { public_ip: publicIp };
  },
});
