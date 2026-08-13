/**
 * Technitium on_install hook
 *
 * When a DHCP server capability is available (e.g., greenwave router),
 * automatically configures it to hand out Technitium's IP as the DNS
 * server to DHCP clients.
 */

import { defineHook } from '@celilo/capabilities';
import type {
  DeployedSystem,
  DhcpServerCapability,
  FirewallCapability,
  HookLogger,
} from '@celilo/capabilities';
import type { TechnitiumConfig } from '../celilo/types';

/**
 * The address DHCP clients must be handed in order to reach this resolver.
 *
 * Hand out the DNS-ingress IP, not the dmz IP (ISS-0156): DHCP clients live in
 * the `internal` LAN and cannot route into the protected 10-net, so they must
 * reach this dmz-resident resolver via the firewall DNS-ingress DNAT. Falls
 * back to the resolver's own IP when no ingress is configured (no firewall).
 *
 * Exported because `reassert_dhcp_dns` re-writes this value on a timer and MUST
 * derive it identically. Two copies of this expression that drift apart give
 * you a refresher that confidently re-asserts the wrong address once a minute,
 * forever — the celilo#626 failure shape.
 */
export function dhcpDnsTarget(
  config: Pick<TechnitiumConfig, 'dns_ingress_ip'>,
  systems: DeployedSystem[],
): string {
  return config.dns_ingress_ip || (systems[0]?.ipv4_address ?? '');
}

export interface TechnitiumOnInstallDeps {
  config: TechnitiumConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { dhcp_server?: DhcpServerCapability; firewall?: FirewallCapability };
}

export async function technitiumOnInstall(deps: TechnitiumOnInstallDeps): Promise<void> {
  const { config, systems, logger, capabilities } = deps;

  const containerIp = systems[0]?.ipv4_address ?? '';

  if (!containerIp) {
    logger.warn('No deployed system found -- skipping DHCP DNS configuration');
    return;
  }

  // Dedicated DNS-ingress DNAT (ISS-0156). Technitium lives in a PROTECTED zone
  // (dmz) so it can see protected-zone query sources for split-horizon. `internal`
  // devices can't route into the 10-net, so the firewall DNATs a dedicated
  // `internal`-subnet ingress IP (IPAM-allocated as dns_ingress_ip) → this
  // resolver's :53 (UDP+TCP). The DNAT preserves the client source, so an
  // `internal` query is seen as 192.168.x → natIp default.
  const dnsIngressIp = config.dns_ingress_ip;
  const firewall = capabilities.firewall;
  if (firewall && dnsIngressIp) {
    logger.info(`Exposing DNS :53 on dedicated ingress ${dnsIngressIp} -> ${containerIp}`);
    for (const protocol of ['UDP', 'TCP'] as const) {
      await firewall.exposeService({
        internalIp: containerIp,
        ports: [53],
        protocol,
        description: 'internal DNS resolver (dns_internal)',
        ingressIp: dnsIngressIp,
      });
    }
    logger.success(`DNS :53 reachable from the internal zone at ${dnsIngressIp}`);
  } else if (dnsIngressIp && !firewall) {
    logger.warn(
      `dns_ingress_ip ${dnsIngressIp} allocated but no firewall capability -- internal-zone devices cannot reach this dmz resolver. Protected zones still reach it directly.`,
    );
  }

  const dhcp = capabilities.dhcp_server;
  if (!dhcp) {
    logger.info(
      'No dhcp_server capability available -- DHCP DNS must be configured manually on your router',
    );
    return;
  }

  const dhcpDnsServer = dhcpDnsTarget(config, systems);
  logger.info(`Configuring DHCP server to hand out ${dhcpDnsServer} as DNS...`);

  // dhcp_server is declared `optional`, and that has to mean optional on
  // FAILURE, not just on absence. Everything this module actually provides --
  // the zones, the resolver, the :53 ingress DNAT -- is already in place by
  // here; handing the resolver out over DHCP is a convenience on top. A router
  // that is slow, wedged or firmware-mismatched must not abort the hook: doing
  // so leaves the module in DEPLOYED and skips the deploy's internal-DNS
  // backfill, which is far worse than clients keeping their old DNS server.
  try {
    const previousServers = await dhcp.getDnsServers();
    logger.info(`Previous DHCP DNS servers: ${previousServers.join(', ')}`);

    await dhcp.setDnsServers([dhcpDnsServer]);

    const currentServers = await dhcp.getDnsServers();
    logger.success(`DHCP DNS servers updated: ${currentServers.join(', ')}`);

    const domain = config.domain;
    if (domain) {
      logger.info(`Setting DHCP search domain to ${domain}...`);
      await dhcp.setDomainName(domain);
      const currentDomain = await dhcp.getDomainName();
      logger.success(`DHCP search domain updated: ${currentDomain}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(
      `DHCP DNS configuration failed: ${message}. Point your router's DHCP DNS at ` +
        `${dhcpDnsServer} manually; the resolver itself is up and serving.`,
    );
  }
}

export default defineHook<TechnitiumConfig, [], ['dhcp_server', 'firewall'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['dhcp_server', 'firewall'],
  handler: async ({ config, systems, capabilities, logger }) =>
    technitiumOnInstall({ config, systems, logger, capabilities }),
});
