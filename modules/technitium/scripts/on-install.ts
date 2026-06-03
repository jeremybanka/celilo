/**
 * Technitium on_install hook
 *
 * When a DHCP server capability is available (e.g., greenwave router),
 * automatically configures it to hand out Technitium's IP as the DNS
 * server to DHCP clients.
 */

import { defineHook } from '@celilo/capabilities';
import type { DeployedSystem, DhcpServerCapability, HookLogger } from '@celilo/capabilities';
import type { TechnitiumConfig } from '../celilo/types';

export interface TechnitiumOnInstallDeps {
  config: TechnitiumConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { dhcp_server?: DhcpServerCapability };
}

export async function technitiumOnInstall(deps: TechnitiumOnInstallDeps): Promise<void> {
  const { config, systems, logger, capabilities } = deps;

  const containerIp = systems[0]?.ipv4_address ?? '';

  if (!containerIp) {
    logger.warn('No deployed system found -- skipping DHCP DNS configuration');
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

  const domain = config.domain;
  if (domain) {
    logger.info(`Setting DHCP search domain to ${domain}...`);
    await dhcp.setDomainName(domain);
    const currentDomain = await dhcp.getDomainName();
    logger.success(`DHCP search domain updated: ${currentDomain}`);
  }
}

export default defineHook<TechnitiumConfig, [], ['dhcp_server'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['dhcp_server'],
  handler: async ({ config, systems, capabilities, logger }) =>
    technitiumOnInstall({ config, systems, logger, capabilities }),
});
