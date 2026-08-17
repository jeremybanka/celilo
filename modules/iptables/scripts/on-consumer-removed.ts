/**
 * iptables `on_consumer_removed` hook (openspec/changes/consumer-removal-cleanup).
 *
 * A module that exposed a service through this firewall is being removed. Its
 * DNAT rules and any zone-wide reach it registered must stop being rendered —
 * and until this hook existed, nothing made that happen: `module remove` deleted
 * celilo's rows and told no provider, so the box kept the rules with nothing in
 * the registry left to explain them.
 *
 * The work is one converge, not a set of deletions. `withdrawConsumer` re-renders
 * the COMPLETE ruleset from the registry with the departing consumer's rows
 * filtered out, so a forward another consumer also owns is still rendered. That
 * is the property that makes it safe to run on a chained firewall: the edge layer
 * keeps a rule because someone still claims it, not because this hook was careful.
 *
 * `firewall_registry` is this module's OWN view of the firewall it provides,
 * injected by the capability-loader only when the module running the hook is the
 * provider — the sibling of the `web_routes` view caddy's `reconcile_routes` uses.
 * Consumers never see it, which is what keeps withdrawal off the consumer-facing
 * capability surface (D11).
 */

import { defineHook } from '@celilo/capabilities';
import type { FirewallProviderView } from '@celilo/capabilities';
import type { IptablesConfig } from '../celilo/types';

export default defineHook<IptablesConfig, [], [], 'on_consumer_removed'>({
  hook: 'on_consumer_removed',
  requires: [],
  optional: [],
  handler: async (ctx) => {
    const { logger, capabilities } = ctx;
    // `consumer` is the contract input the framework injects (contracts/v1.ts).
    const consumer = (ctx.consumer as string) ?? '';
    if (!consumer) {
      throw new Error('on_consumer_removed: no consumer given');
    }

    const registry = (capabilities as Record<string, unknown>).firewall_registry as
      | FirewallProviderView
      | undefined;
    if (!registry) {
      // Loud rather than a quiet success. Returning "nothing to do" here would
      // report a withdrawal that never happened, which is the exact silence this
      // change exists to end.
      throw new Error(
        `on_consumer_removed: no firewall_registry view was injected, so the ruleset was NOT re-rendered without '${consumer}'. Its DNAT rules are still on the box.`,
      );
    }

    await registry.withdrawConsumer(consumer);
    logger.success(`Ruleset re-rendered without '${consumer}'`);
  },
});
