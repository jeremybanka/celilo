/**
 * greenwave `on_consumer_removed` hook (openspec/changes/consumer-removal-cleanup).
 *
 * A module that exposed a service through this router is being removed. Drop the
 * forwards it asked for from this module's registry, so the health check stops
 * expecting a forward for a module that no longer exists.
 *
 * HONEST LIMIT, stated rather than hidden: the forward on the ROUTER is not
 * removed. This provider drives a consumer ISP router through its web UI, which
 * offers no delete — the same limit `unexposeService` always carried. Deploy a
 * firewall module that renders its own ruleset (iptables) where a forward has to
 * actually go away. The warning below is what tells an operator that, at the
 * moment it matters.
 */

import { defineHook } from '@celilo/capabilities';
import type { GreenwaveConfig } from '../celilo/types';
import { unregisterForwardsForConsumer } from './port-forward-registry';

export default defineHook<GreenwaveConfig, [], [], 'on_consumer_removed'>({
  hook: 'on_consumer_removed',
  requires: [],
  optional: [],
  handler: async (ctx) => {
    const { logger } = ctx;
    // `consumer` is the contract input the framework injects (contracts/v1.ts).
    const consumer = (ctx.consumer as string) ?? '';
    if (!consumer) {
      throw new Error('on_consumer_removed: no consumer given');
    }

    const dropped = unregisterForwardsForConsumer(consumer);
    if (dropped.length === 0) {
      logger.info(`Nothing registered for '${consumer}'`);
      return;
    }

    logger.success(`Dropped ${dropped.length} registry entry(s) for '${consumer}'`);
    logger.warn(
      `The router still forwards ${dropped.map((f) => `${f.externalPort}/${f.protocol}`).join(', ')} to ${dropped[0].internalIp}. This router has no delete API — remove them in its web UI.`,
    );
  },
});
