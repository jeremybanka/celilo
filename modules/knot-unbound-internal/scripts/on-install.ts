/**
 * dns-internal on_install hook
 *
 * On deploy this internal resolver becomes the fleet's primary DNS:
 *   1. Repoint the system `dns.primary` at this server's internal ingress and,
 *      when configured, `dns.fallback` at the independently hosted secondary.
 *      Public resolvers remain bootstrap-only instead of becoming a bypass for
 *      internal names when the primary is unavailable.
 *   2. If a dhcp_server capability is available, configure it to hand
 *      out this server's IP to DHCP clients.
 *
 * The testable core is `knotOnInstall` — it accepts mock capabilities
 * and an injected `runCelilo` directly.
 */

import { execFileSync } from 'node:child_process';
import { defineHook } from '@celilo/capabilities';
import type {
  DeployedSystem,
  DhcpServerCapability,
  FirewallCapability,
  HookLogger,
} from '@celilo/capabilities';
import type { KnotUnboundInternalConfig } from '../celilo/types';

export interface KnotOnInstallDeps {
  config: KnotUnboundInternalConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { dhcp_server?: DhcpServerCapability; firewall?: FirewallCapability };
  /**
   * Run the celilo CLI with argv (no shell) and return stdout. Injected
   * so the core stays testable; the real hook wires execFileSync. When
   * omitted, the dns.primary repoint is skipped.
   */
  runCelilo?: (args: string[]) => string;
}

// ESC char for stripping ANSI colour sequences. Built via fromCharCode so
// no control character appears in the regex source.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/**
 * Parse the value out of `celilo system config get <key>` output, which
 * prints `<key> = <value>` (possibly with ANSI colour). Returns undefined
 * if the key isn't present.
 */
export function parseConfigGetValue(stdout: string, key: string): string | undefined {
  const clean = stdout.replace(ANSI, '');
  const match = clean.match(new RegExp(`${key.replace(/\./g, '\\.')}\\s*=\\s*(\\S+)`));
  return match ? match[1] : undefined;
}

/**
 * Repoint system dns.primary at this internal resolver, demoting the
 * previously-discovered upstream to dns.fallback. Non-fatal: a failure
 * here shouldn't abort the deploy (the resolver still works; the aspect
 * fan-out handles fleet /etc/resolv.conf independently).
 */
function repointDnsResolvers(
  primaryIp: string,
  secondaryIp: string | undefined,
  runCelilo: (args: string[]) => string,
  logger: HookLogger,
): void {
  if (secondaryIp) {
    runCelilo([
      'system',
      'apply-config',
      `dns.primary=${primaryIp}`,
      `dns.fallback=${secondaryIp}`,
    ]);
    logger.success(`DNS resolvers configured: primary ${primaryIp}, secondary ${secondaryIp}`);
    return;
  }

  let priorPrimary: string | undefined;
  try {
    priorPrimary = parseConfigGetValue(
      runCelilo(['system', 'config', 'get', 'dns.primary']),
      'dns.primary',
    );
  } catch {
    // dns.primary not set yet — nothing to demote.
  }

  const args = ['system', 'apply-config', `dns.primary=${primaryIp}`];
  const demote = priorPrimary && priorPrimary !== primaryIp;
  if (demote) {
    args.push(`dns.fallback=${priorPrimary}`);
  }
  runCelilo(args);
  logger.success(
    `dns.primary repointed at internal resolver ${primaryIp}${demote ? ` (fallback ${priorPrimary})` : ''}`,
  );
}

export async function knotOnInstall(deps: KnotOnInstallDeps): Promise<void> {
  const { config, systems, logger, capabilities, runCelilo } = deps;

  const containerIp = systems[0]?.ipv4_address ?? '';

  if (!containerIp) {
    logger.warn('No deployed system found — skipping DNS handoff + DHCP configuration');
    return;
  }

  const dnsIngressIp = config.dns_ingress_ip;
  const primaryClientIp = dnsIngressIp || containerIp;
  const secondaryClientIp = config.secondary_ip;

  // DNS handoff (runs regardless of whether a dhcp_server is present).
  if (runCelilo) {
    try {
      repointDnsResolvers(primaryClientIp, secondaryClientIp, runCelilo, logger);
    } catch (err) {
      logger.warn(
        `Failed to configure system DNS resolvers: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Dedicated DNS-ingress DNAT (ISS-0156). This resolver lives in a PROTECTED
  // zone (dmz) so it can see protected-zone query sources for split-horizon
  // views. `internal` devices can't route into the 10-net, so the firewall DNATs
  // a dedicated `internal`-subnet ingress IP (IPAM-allocated as dns_ingress_ip) →
  // this resolver's :53. DNS needs both UDP and TCP. The DNAT preserves the
  // client source, so an `internal` query is seen as 192.168.x → no protected
  // view → natIp default; protected zones reach the resolver's dmz IP directly.
  const firewall = capabilities.firewall;
  if (firewall && dnsIngressIp) {
    logger.info(`Exposing DNS :53 on dedicated ingress ${dnsIngressIp} → ${containerIp}`);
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
      `dns_ingress_ip ${dnsIngressIp} allocated but no firewall capability — internal-zone devices cannot reach this dmz resolver. Protected zones still reach it directly.`,
    );
  }

  const dhcp = capabilities.dhcp_server;
  if (!dhcp) {
    logger.info('No dhcp_server capability — configure DNS on your router manually');
    return;
  }

  // Hand out the DNS-ingress IP, not the dmz IP (ISS-0156): DHCP clients live in
  // the `internal` LAN and can't route into the protected 10-net, so they reach
  // this dmz resolver via the firewall DNS-ingress DNAT. Falls back to the
  // resolver's own IP when no ingress is configured (no firewall).
  const dhcpDnsServers = [primaryClientIp, secondaryClientIp].filter(
    (ip): ip is string => typeof ip === 'string' && ip.length > 0,
  );
  logger.info(`Configuring DHCP server to hand out ${dhcpDnsServers.join(', ')} as DNS...`);
  await dhcp.setDnsServers(dhcpDnsServers);
  logger.success(`DHCP DNS updated: ${(await dhcp.getDnsServers()).join(', ')}`);

  const domain = config.domain;
  if (domain) {
    await dhcp.setDomainName(domain);
    logger.success(`DHCP search domain: ${await dhcp.getDomainName()}`);
  }
}

export default defineHook<KnotUnboundInternalConfig, [], ['dhcp_server', 'firewall'], 'on_install'>(
  {
    hook: 'on_install',
    requires: [],
    optional: ['dhcp_server', 'firewall'],
    handler: async ({ config, systems, capabilities, logger }) =>
      knotOnInstall({
        config,
        systems,
        logger,
        capabilities,
        runCelilo: (args) => execFileSync('celilo', args, { encoding: 'utf-8' }),
      }),
  },
);
