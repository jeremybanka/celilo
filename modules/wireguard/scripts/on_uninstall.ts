/**
 * wireguard — on_uninstall hook.
 *
 * Withdraws what the module registered: the trusted source and the exposed
 * listen port. The next converge simply does not render them.
 *
 * The interface itself is deliberately LEFT RUNNING. It is the operator's
 * recovery path into the firewall, and tearing it down as a side effect of
 * removing the module could sever the session issuing the removal. Losing
 * celilo's ownership is a smaller problem than losing the box.
 */

import { defineHook } from '@celilo/capabilities';
import { supportsTrustedSources } from '@celilo/capabilities';
import type { FirewallCapability, HookLogger } from '@celilo/capabilities';
import type { WireguardConfig } from '../celilo/types';

export interface WireguardUninstallDeps {
  config: WireguardConfig;
  firewall: FirewallCapability | undefined;
  logger: HookLogger;
}

export async function wireguardUninstall(deps: WireguardUninstallDeps): Promise<void> {
  const { config, firewall, logger } = deps;

  if (!firewall) {
    logger.warn('wireguard: no firewall capability — nothing to withdraw');
    return;
  }

  if (supportsTrustedSources(firewall)) {
    // A module with no client subnet never registered one. That is not an error
    // on the way out: the network is celilo's, and it may have been withdrawn
    // (or never defined) without this module getting a say.
    if (!config.client_subnet) {
      logger.info('wireguard: no client subnet on record — no trusted source to withdraw');
    } else {
      await firewall.withdrawTrustedSource(config.client_subnet);
      logger.success(`wireguard: ${config.client_subnet} withdrawn as a trusted source`);
    }
  } else {
    // Nothing was ever registered — on_install would have refused to deploy
    // against a provider that cannot grant reach.
    logger.info('wireguard: firewall provider holds no trusted-source registrations');
  }

  await firewall.unexposeService({
    internalIp: config.host_ip,
    ports: [config.listen_port],
  });
  logger.success(`wireguard: ${config.listen_port}/UDP unexposed`);

  logger.info(
    `wireguard: ${config.interface} left running — it is the recovery path into ${config.host_ip}; remove it by hand if that is what you want`,
  );
}

export default defineHook<WireguardConfig, ['firewall'], [], 'on_uninstall'>({
  hook: 'on_uninstall',
  requires: ['firewall'],
  handler: async ({ config, capabilities, logger }) =>
    wireguardUninstall({ config, firewall: capabilities.firewall, logger }),
});
