/**
 * iptables — on_install hook.
 *
 * Runs after the firewall rules are applied to the target. It used to do one
 * more thing: write `network.<zone>.{subnet,gateway,vlan}` into system config
 * from a `provided_networks` config array, which made this module the author of
 * the fleet's addressing. That is gone
 * (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md).
 *
 * The manifest now REQUIRES those networks instead, resolved from the zones this
 * firewall has legs on, and celilo defines them before the deploy reaches any
 * hook. Two things follow, and the second is the reason it was worth doing:
 *
 *   - The legs and the declared networks became ONE list. They were two
 *     hand-maintained ones — `zones` and `provided_networks` — and nothing made
 *     them agree; a leg missing from the second classifies `alien`, which on a
 *     firewall with a recorded baseline means disabled.
 *   - A network defined before the hook runs is visible to consumers built
 *     before the hook runs. Ordering inside a hook could never achieve that
 *     (celilo#759).
 *
 * What remains here is the one thing that IS this module's: egress NAT on its
 * own external interface.
 */

import { defineHook, execRunner } from '@celilo/capabilities';
import type { IptablesConfig } from '../celilo/types';
import { ensureEgressNat } from './firewall-functions';

export default defineHook<IptablesConfig, [], [], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: [],
  handler: async ({ config, logger }) => {
    // Egress NAT on the firewall's external interface (ISS-0156). celilo OWNS
    // the firewall's WAN NAT, scoped to the external interface, instead of
    // relying on a blanket MASQUERADE that would also NAT inter-zone traffic and
    // break source-based DNS views. No-op when there is no external interface
    // (upstream-delegation topology).
    if (config.firewall_ip) {
      try {
        ensureEgressNat(execRunner, config.firewall_ip, (m) => logger.info(`iptables: ${m}`));
      } catch (err) {
        logger.warn(
          `iptables: egress NAT setup failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return { success: true };
  },
});
