/**
 * wireguard — on_uninstall hook.
 *
 * It no longer withdraws anything. The trusted source and the exposed listen
 * port are the FIREWALL's to forget: its `on_consumer_removed` hook re-renders
 * its ruleset without this module, and that is the only path
 * (openspec/changes/consumer-removal-cleanup, D11/D12). Withdrawing from here as
 * well would run the same operation twice, and two paths that can disagree is
 * what left rules on boxes with nothing in the registry to explain them.
 *
 * What remains is the one thing that IS this module's, and the reason this hook
 * still exists at all: the interface is deliberately LEFT RUNNING. It is the
 * operator's recovery path into the firewall, and tearing it down as a side
 * effect of removing the module could sever the session issuing the removal.
 * Losing celilo's ownership is a smaller problem than losing the box — and an
 * operator who is not TOLD that is left believing the tunnel is gone.
 */

import { defineHook } from '@celilo/capabilities';
import type { HookLogger } from '@celilo/capabilities';
import type { WireguardConfig } from '../celilo/types';

export interface WireguardUninstallDeps {
  config: WireguardConfig;
  logger: HookLogger;
}

export async function wireguardUninstall(deps: WireguardUninstallDeps): Promise<void> {
  const { config, logger } = deps;

  logger.info(
    `wireguard: ${config.interface} left running — it is the recovery path into ${config.host_ip}; remove it by hand if that is what you want`,
  );
}

export default defineHook<WireguardConfig, [], [], 'on_uninstall'>({
  hook: 'on_uninstall',
  requires: [],
  handler: async ({ config, logger }) => wireguardUninstall({ config, logger }),
});
