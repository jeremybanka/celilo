/**
 * Enrols this fixture's single peer through `control_plane_vpn`.
 *
 * The capability call is the whole hook. Everything that makes enrolment safe —
 * that the address is inside `client_pool`, that the key is well formed, that a
 * peer the operator declared by hand is out of reach — belongs to the provider,
 * and a consumer that re-checked any of it would be asserting a copy of someone
 * else's rule.
 */

import { defineHook } from '@celilo/capabilities';
import type { ControlPlaneVpnCapability, HookLogger } from '@celilo/capabilities';
import type { HelloVpnAlphaConfig } from '../celilo/types';

export interface EnrolDeps {
  config: HelloVpnAlphaConfig;
  logger: HookLogger;
  vpn: ControlPlaneVpnCapability;
}

export async function enrolClient(deps: EnrolDeps): Promise<void> {
  const { config, logger, vpn } = deps;

  const result = await vpn.registerClient({
    publicKey: config.client_public_key,
    address: config.client_address,
    label: config.client_label,
  });

  // `created: false` means the same key and address were already registered —
  // registration is idempotent on the public key, so a replayed reconcile is
  // not an error and must not read as one.
  logger.success(
    `hello-vpn-alpha: ${result.created ? 'enrolled' : 'already enrolled'} ${config.client_label} at ${config.client_address}`,
  );
}

export default defineHook<HelloVpnAlphaConfig, ['control_plane_vpn'], [], 'on_install'>({
  hook: 'on_install',
  requires: ['control_plane_vpn'],
  handler: async ({ config, logger, capabilities }) =>
    enrolClient({ config, logger, vpn: capabilities.control_plane_vpn }),
});
