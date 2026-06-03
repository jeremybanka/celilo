/**
 * dns-internal on_install hook
 *
 * On deploy this internal resolver becomes the fleet's primary DNS:
 *   1. Repoint the system `dns.primary` at this server (the previously
 *      discovered upstream becomes `dns.fallback`) — the dns_internal
 *      handoff, v2/NETWORK_CONFIG_TO_FIREWALL.md D7. (The base-module
 *      aspect separately rewrites each fleet system's /etc/resolv.conf;
 *      this updates the system-config source of truth.)
 *   2. If a dhcp_server capability is available, configure it to hand
 *      out this server's IP to DHCP clients.
 *
 * The testable core is `knotOnInstall` — it accepts mock capabilities
 * and an injected `runCelilo` directly.
 */

import { execFileSync } from 'node:child_process';
import { defineHook } from '@celilo/capabilities';
import type { DeployedSystem, DhcpServerCapability, HookLogger } from '@celilo/capabilities';
import type { KnotUnboundInternalConfig } from '../celilo/types';

export interface KnotOnInstallDeps {
  config: KnotUnboundInternalConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: { dhcp_server?: DhcpServerCapability };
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
function repointDnsPrimary(
  serverIp: string,
  runCelilo: (args: string[]) => string,
  logger: HookLogger,
): void {
  let priorPrimary: string | undefined;
  try {
    priorPrimary = parseConfigGetValue(
      runCelilo(['system', 'config', 'get', 'dns.primary']),
      'dns.primary',
    );
  } catch {
    // dns.primary not set yet — nothing to demote.
  }

  const args = ['system', 'apply-config', `dns.primary=${serverIp}`];
  const demote = priorPrimary && priorPrimary !== serverIp;
  if (demote) {
    args.push(`dns.fallback=${priorPrimary}`);
  }
  runCelilo(args);
  logger.success(
    `dns.primary repointed at internal resolver ${serverIp}${demote ? ` (fallback ${priorPrimary})` : ''}`,
  );
}

export async function knotOnInstall(deps: KnotOnInstallDeps): Promise<void> {
  const { config, systems, logger, capabilities, runCelilo } = deps;

  const containerIp = systems[0]?.ipv4_address ?? '';

  if (!containerIp) {
    logger.warn('No deployed system found — skipping DNS handoff + DHCP configuration');
    return;
  }

  // DNS handoff (runs regardless of whether a dhcp_server is present).
  if (runCelilo) {
    try {
      repointDnsPrimary(containerIp, runCelilo, logger);
    } catch (err) {
      logger.warn(
        `Failed to repoint dns.primary at ${containerIp}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const dhcp = capabilities.dhcp_server;
  if (!dhcp) {
    logger.info('No dhcp_server capability — configure DNS on your router manually');
    return;
  }

  logger.info(`Configuring DHCP server to hand out ${containerIp} as DNS...`);
  await dhcp.setDnsServers([containerIp]);
  logger.success(`DHCP DNS updated: ${(await dhcp.getDnsServers()).join(', ')}`);

  const domain = config.domain;
  if (domain) {
    await dhcp.setDomainName(domain);
    logger.success(`DHCP search domain: ${await dhcp.getDomainName()}`);
  }
}

export default defineHook<KnotUnboundInternalConfig, [], ['dhcp_server'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['dhcp_server'],
  handler: async ({ config, systems, capabilities, logger }) =>
    knotOnInstall({
      config,
      systems,
      logger,
      capabilities,
      runCelilo: (args) => execFileSync('celilo', args, { encoding: 'utf-8' }),
    }),
});
