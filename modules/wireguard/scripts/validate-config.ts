/**
 * wireguard — validate_config hook.
 *
 * Rejects a configuration that cannot produce a working tunnel before anything
 * is applied to the host that the operator reaches the fleet through.
 */

import { defineHook, execRunner, isInSubnet, probe } from '@celilo/capabilities';
import type { HookLogger, Runner } from '@celilo/capabilities';
import type { WireguardConfig } from '../celilo/types';
import { type WireguardPeer, deriveServerAddress } from './wireguard-config';

const CIDR = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\/\d{1,2}$/;
/** wg-quick's own constraint: IFNAMSIZ minus the NUL, and no path separators. */
const IFACE = /^[A-Za-z0-9_=+.-]{1,15}$/;

export interface ValidateConfigDeps {
  run: Runner;
  config: WireguardConfig;
  logger: HookLogger;
}

/** Pure config checks, separate from the reachability probe so both are testable. */
export function validateWireguardConfig(config: WireguardConfig): void {
  if (!config.interface || !IFACE.test(config.interface)) {
    throw new Error(
      `interface must be a valid WireGuard interface name (got ${JSON.stringify(config.interface)}). Name the tunnel explicitly — a host may run more than one, serving unrelated purposes.`,
    );
  }
  if (
    !Number.isInteger(config.listen_port) ||
    config.listen_port < 1 ||
    config.listen_port > 65535
  ) {
    throw new Error(
      `listen_port must be a port number (got ${JSON.stringify(config.listen_port)})`,
    );
  }
  if (!config.client_subnet || !CIDR.test(config.client_subnet)) {
    throw new Error(
      `client_subnet must be a CIDR, e.g. 10.255.255.0/24 (got ${JSON.stringify(config.client_subnet)})`,
    );
  }
  // Fails here rather than at render time on the firewall.
  deriveServerAddress(config.client_subnet);

  // THE POOL SPLIT, checked before anything is applied (design D4).
  //
  // `client_pool` is the range the `control_plane_vpn` capability allocates
  // from. The two allocators — a consuming module's, and the operator's hand —
  // cannot see each other, so the range is divided rather than negotiated, and
  // this is the only place a bad division is caught. It has to refuse at
  // validate time: by the time a collision shows up, a client is holding a
  // config for an address that belongs to someone else, and the symptom is
  // someone else's tunnel breaking.
  if (config.client_pool) {
    if (!CIDR.test(config.client_pool)) {
      throw new Error(
        `client_pool must be a CIDR, e.g. 10.255.255.128/25 (got ${JSON.stringify(config.client_pool)})`,
      );
    }
    if (config.client_subnet && !isInSubnet(config.client_pool, config.client_subnet)) {
      throw new Error(
        `client_pool ${config.client_pool} is not inside the tunnel's client subnet ${config.client_subnet}. The pool is a carve-out of the subnet the tunnel serves; an address outside it is not reachable over the tunnel at all.`,
      );
    }
  }

  const seen = new Set<string>();
  for (const peer of (config.peers ?? []) as WireguardPeer[]) {
    if (!peer.name) throw new Error('every peer needs a name');
    if (!peer.public_key) throw new Error(`peer '${peer.name}' has no public_key`);
    // Guard against an operator pasting a private key into a public-key field —
    // it would end up in module config, which is the one place key material
    // must never be.
    if (peer.public_key.length !== 44 || !peer.public_key.endsWith('=')) {
      throw new Error(
        `peer '${peer.name}': public_key is not a base64 WireGuard key (44 chars ending in '=')`,
      );
    }
    if (!peer.allowed_ips) throw new Error(`peer '${peer.name}' has no allowed_ips`);
    // A declared peer inside the pool is the bad split, named concretely.
    if (config.client_pool && isInSubnet(peer.allowed_ips, config.client_pool)) {
      throw new Error(
        `peer '${peer.name}' has allowed_ips ${peer.allowed_ips}, which is inside client_pool ${config.client_pool}. That range is reserved for clients registered through the control_plane_vpn capability, which allocates from it without seeing this file — so the two would eventually pick the same address. Move this peer outside the pool, or narrow the pool.`,
      );
    }
    if (seen.has(peer.public_key)) {
      throw new Error(`peer '${peer.name}' reuses a public_key already assigned to another peer`);
    }
    seen.add(peer.public_key);
  }
}

export async function wireguardValidateConfig(deps: ValidateConfigDeps): Promise<void> {
  const { run, config, logger } = deps;
  validateWireguardConfig(config);

  logger.info(`Tunnel ${config.interface} on ${config.host_ip}, clients ${config.client_subnet}`);
  logger.info(`Testing SSH to ${config.host_ip}...`);
  // REACHABILITY ONLY. This used to run `wg --version` too and fail the deploy
  // when it was absent, which made the module impossible to deploy to a host
  // that did not already have wireguard on it — and told the operator to go
  // install it by hand over the access this deploy exists to provide. Installing
  // is `on_install`'s job now (`buildEnsureToolsCommand`); a validate hook must
  // not change the box, and refusing was the only other thing it could do.
  const result = probe(
    { ipv4_address: config.host_ip },
    { kind: 'command', command: 'hostname' },
    run,
    { timeoutMs: 30_000 },
  );
  if (!result.healthy) {
    throw new Error(`Cannot reach the VPN host at ${config.host_ip}: ${result.detail}`);
  }
  logger.success(`Connected to: ${result.detail.split('\n')[0]}`);
}

export default defineHook<WireguardConfig, [], [], 'validate_config'>({
  hook: 'validate_config',
  requires: [],
  handler: async ({ config, logger }) =>
    wireguardValidateConfig({ run: execRunner, config, logger }),
});
