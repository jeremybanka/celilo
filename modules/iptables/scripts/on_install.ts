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
 * Deployment is also a policy event. Zone declarations, trusted-subnet
 * overrides, and interface classification can change without any consumer
 * registering a port forward. The provider must therefore converge its full
 * registry-backed ruleset here; waiting for an unrelated consumer event leaves
 * the deployed configuration stored in celilo but absent from the firewall.
 */

import { defineHook } from '@celilo/capabilities';
import type { FirewallProviderView } from '@celilo/capabilities';
import type { IptablesConfig } from '../celilo/types';

export default defineHook<IptablesConfig, [], [], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: [],
  handler: async ({ capabilities, logger }) => {
    const registry = (capabilities as Record<string, unknown>).firewall_registry as
      | FirewallProviderView
      | undefined;
    if (!registry) {
      throw new Error(
        'on_install: no firewall_registry provider view was injected, so the declared firewall policy was NOT applied',
      );
    }

    await registry.converge();
    logger.success('Complete firewall policy converged');
    return { success: true };
  },
});
