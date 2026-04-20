/**
 * dns-internal on_install hook
 *
 * If a DHCP server capability is available, configures it to hand out
 * this DNS server's IP to DHCP clients automatically.
 */

import { defineHook } from '@celilo/capabilities';
import type { DnsInternalConfig } from '../celilo/types';

export default defineHook<DnsInternalConfig, [], ['dhcp_server'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['dhcp_server'],
  handler: async ({ config, capabilities, logger }) => {
    const containerIp = String(
      (config as unknown as Record<string, unknown>).target_ip ?? '',
    ).split('/')[0];

    if (!containerIp) {
      logger.warn('No container IP configured — skipping DHCP DNS configuration');
      return;
    }

    const dhcp = capabilities.dhcp_server;
    if (!dhcp) {
      logger.info('No dhcp_server capability — configure DNS on your router manually');
      return;
    }

    logger.info(`Configuring DHCP server to hand out ${containerIp} as DNS...`);
    await dhcp.setDnsServers([containerIp]);
    logger.success(`DHCP DNS updated: ${(await dhcp.getDnsServers()).join(', ')}`);

    const primaryZone = config.primary_zone;
    if (primaryZone) {
      await dhcp.setDomainName(primaryZone);
      logger.success(`DHCP search domain: ${await dhcp.getDomainName()}`);
    }
  },
});
