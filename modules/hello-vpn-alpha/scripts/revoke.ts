/**
 * Revokes this fixture's peer on uninstall.
 *
 * Revoking by PUBLIC KEY rather than by "everything I registered": the
 * capability can only reach clients registered through it, so a consumer cannot
 * revoke an operator's hand-declared peer even by accident — the two live under
 * different keys in the provider's config.
 *
 * When this is the last registered peer the provider renders a tunnel with zero
 * `[Peer]` blocks, which is exactly the case celilo#765 could not express: an
 * empty list used to mean "adopt whatever is running" and the last peer was
 * therefore unrevocable.
 */

import { defineHook } from '@celilo/capabilities';
import type { ControlPlaneVpnCapability, HookLogger } from '@celilo/capabilities';
import type { HelloVpnAlphaConfig } from '../celilo/types';

export interface RevokeDeps {
  config: HelloVpnAlphaConfig;
  logger: HookLogger;
  vpn: ControlPlaneVpnCapability;
}

export async function revokeClient(deps: RevokeDeps): Promise<void> {
  const { config, logger, vpn } = deps;

  // Never throws for an unknown key, so an uninstall after a partial install is
  // not a second failure on top of the first.
  await vpn.revokeClient({ publicKey: config.client_public_key });
  logger.success(`hello-vpn-alpha: revoked ${config.client_label}`);
}

export default defineHook<HelloVpnAlphaConfig, ['control_plane_vpn'], [], 'on_uninstall'>({
  hook: 'on_uninstall',
  requires: ['control_plane_vpn'],
  handler: async ({ config, logger, capabilities }) =>
    revokeClient({ config, logger, vpn: capabilities.control_plane_vpn }),
});
