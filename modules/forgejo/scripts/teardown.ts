/**
 * forgejo — on_uninstall hook.
 *
 * Phase 1.5 of openspec/specs/forgejo-runner/spec.md: unwind the firewall DNAT rule for
 * git-over-SSH alongside the Phase 1.2 Caddy route. Order of
 * operations is the inverse of setup's install:
 *
 *   1. (here) firewall.unexposeService — close the public SSH port
 *   2. (here) public_web.unregister_routes — drop the HTTPS site block
 *   3. (out of scope for this hook) terraform destroy — torch the LXC
 *
 * Reasons we DON'T do certain things in teardown:
 *   • idp.revoke_oidc_client: the Authentik application is shared
 *     conceptually with operator users; a transient uninstall
 *     shouldn't blow away their SSO history. Future spec phase can
 *     add an opt-in flag if needed.
 *   • dns_registrar removeHost: the capability doesn't expose a
 *     removal API today. The A record points at the firewall's
 *     external IP regardless — leaving it in place doesn't strand
 *     anything; the operator can clean up DNS manually if needed.
 *
 * Failures here are warned-but-non-fatal so a transient outage
 * (Caddy unreachable, firewall API stuck) doesn't strand the
 * module in a half-removed state. Terraform destroy follows
 * regardless.
 */

import { defineHook } from '@celilo/capabilities';
import type {
  DeployedSystem,
  FirewallCapability,
  HookLogger,
  PublicWebCapability,
} from '@celilo/capabilities';
import type { ForgejoConfig } from '../celilo/types';

export interface ForgejoTeardownDeps {
  config: ForgejoConfig;
  /** The module's deployed system(s); forgejo deploys exactly one container. */
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: {
    public_web?: PublicWebCapability;
    firewall?: FirewallCapability;
  };
}

export async function forgejoTeardown(deps: ForgejoTeardownDeps): Promise<void> {
  const { config, systems, logger, capabilities } = deps;
  // The forgejo container's own IPv4 (already CIDR-stripped) from the
  // deployed-systems model. Empty when the module never deployed a host —
  // teardown then just skips the IP-keyed cleanup. openspec/specs/module-systems-addressing/spec.md.
  const containerIp = systems[0]?.ipv4_address ?? '';

  // 1. Close the SSH port forward. (Phase 1.5)
  if (capabilities.firewall && containerIp) {
    try {
      logger.info(`Closing SSH port forward on port ${config.ssh_external_port}`);
      await capabilities.firewall.unexposeService({
        internalIp: containerIp,
        ports: [config.ssh_external_port],
      });
      logger.success('SSH port forward removed');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`firewall.unexposeService failed (continuing teardown): ${msg}`);
    }
  } else if (!capabilities.firewall) {
    logger.warn('firewall capability not available — skipping SSH port cleanup');
  }

  // 2. Drop the Caddy route. (Phase 1.2)
  if (capabilities.public_web) {
    try {
      logger.info('Unregistering forgejo reverse-proxy route(s) from Caddy');
      await capabilities.public_web.unregister_routes();
      logger.success('Caddy routes cleared');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`unregister_routes failed (continuing teardown): ${msg}`);
    }
  } else {
    logger.warn('public_web capability not available — skipping Caddy route cleanup');
  }
}

export default defineHook<ForgejoConfig, [], ['public_web', 'firewall'], 'on_uninstall'>({
  hook: 'on_uninstall',
  requires: [],
  optional: ['public_web', 'firewall'],
  handler: async ({ config, systems, logger, capabilities }) =>
    forgejoTeardown({ config, systems, logger, capabilities }),
});
