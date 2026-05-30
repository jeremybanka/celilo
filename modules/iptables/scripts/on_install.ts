/**
 * iptables — on_install hook.
 *
 * Runs after the firewall rules are applied to the target. Its job here
 * (per v2/NETWORK_CONFIG_TO_FIREWALL.md) is to PROVIDE the network zones
 * this firewall segments off the internal LAN: for each entry in
 * `provided_networks` it writes network.<zone>.subnet/gateway/vlan into
 * system config, so celilo can place modules in those zones and infer
 * the zone of machines added there.
 *
 * Network addressing is no longer defaulted/seeded — dmz/app/secure come
 * into existence only when a firewall like this one provides them.
 */

import { execFileSync } from 'node:child_process';
import { defineHook } from '@celilo/capabilities';
import type { IptablesConfig } from '../celilo/types';

export interface ProvidedNetwork {
  zone: string;
  subnet: string;
  gateway?: string;
  vlan?: number;
}

/** Zones a firewall may provide. `internal` is the mgmt box's own network. */
const PROVIDABLE_ZONES = new Set(['dmz', 'app', 'secure']);

/**
 * Normalize the `provided_networks` config value (stored as JSON) into a
 * validated list. Entries missing a zone/subnet, or naming a non-
 * providable zone, are dropped.
 */
export function parseProvidedNetworks(raw: unknown): ProvidedNetwork[] {
  if (!Array.isArray(raw)) return [];
  const out: ProvidedNetwork[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    if (typeof obj.zone !== 'string' || !PROVIDABLE_ZONES.has(obj.zone)) continue;
    if (typeof obj.subnet !== 'string' || obj.subnet.length === 0) continue;
    out.push({
      zone: obj.zone,
      subnet: obj.subnet,
      gateway: typeof obj.gateway === 'string' ? obj.gateway : undefined,
      vlan: typeof obj.vlan === 'number' ? obj.vlan : undefined,
    });
  }
  return out;
}

/** Build `celilo system apply-config` key=value args for the given zones. */
export function buildApplyConfigArgs(networks: ProvidedNetwork[]): string[] {
  const args: string[] = [];
  for (const n of networks) {
    args.push(`network.${n.zone}.subnet=${n.subnet}`);
    if (n.gateway) args.push(`network.${n.zone}.gateway=${n.gateway}`);
    if (n.vlan !== undefined) args.push(`network.${n.zone}.vlan=${n.vlan}`);
  }
  return args;
}

export default defineHook<IptablesConfig, [], [], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: [],
  handler: async ({ config, logger }) => {
    const networks = parseProvidedNetworks(config.provided_networks);
    if (networks.length === 0) {
      logger.info(
        'iptables: no provided_networks configured — not adding any zones to system config.',
      );
      return { success: true };
    }

    const args = buildApplyConfigArgs(networks);
    logger.info(
      `iptables: providing zones ${networks.map((n) => `${n.zone}=${n.subnet}`).join(', ')}`,
    );
    // argv form (no shell) — values are simple but keep it consistent
    // with the no-shell rule for apply-config.
    execFileSync('celilo', ['system', 'apply-config', ...args], { stdio: 'inherit' });
    logger.success('iptables: zone subnets written to system config');
    return { success: true };
  },
});
