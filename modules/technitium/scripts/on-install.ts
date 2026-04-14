/**
 * Technitium on_install hook
 *
 * When a DHCP server capability is available (e.g., greenwave router),
 * automatically configures it to hand out Technitium's IP as the DNS
 * server to DHCP clients.
 */

import { defineHook } from '@celilo/capabilities';
import type { TechnitiumConfig } from '../conductor/types';

export default defineHook<TechnitiumConfig, [], ['dhcp_server'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['dhcp_server'],
  handler: async ({ config, capabilities, logger }) => {
    const containerIp = String(
      (config as unknown as Record<string, unknown>).container_ip || '',
    ).split('/')[0];

    if (!containerIp) {
      logger.warn('No container IP configured -- skipping DHCP DNS configuration');
      return;
    }

    const dhcp = capabilities.dhcp_server;
    if (!dhcp) {
      logger.info(
        'No dhcp_server capability available -- DHCP DNS must be configured manually on your router',
      );
      return;
    }

    logger.info(`Configuring DHCP server to hand out ${containerIp} as DNS...`);

    const previousServers = await dhcp.getDnsServers();
    logger.info(`Previous DHCP DNS servers: ${previousServers.join(', ')}`);

    await dhcp.setDnsServers([containerIp]);

    const currentServers = await dhcp.getDnsServers();
    logger.success(`DHCP DNS servers updated: ${currentServers.join(', ')}`);

    // Set search domain so clients can resolve short hostnames (e.g., "ping authentik")
    const primaryZone = config.primary_zone;
    if (primaryZone) {
      logger.info(`Setting DHCP search domain to ${primaryZone}...`);
      await dhcp.setDomainName(primaryZone);
      const currentDomain = await dhcp.getDomainName();
      logger.success(`DHCP search domain updated: ${currentDomain}`);
    }
  },
});
