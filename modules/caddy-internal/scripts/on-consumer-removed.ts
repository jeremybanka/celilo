/**
 * caddy-internal `on_consumer_removed` hook (openspec/changes/consumer-removal-cleanup).
 *
 * A module that published a private site or proxy through this ingress is being
 * removed. Re-render the Caddyfile without its routes and reclaim its web roots.
 *
 * This module needs its own hook rather than riding on core's, because its route
 * table is not celilo's. `private_web` routes live in caddy-internal's OWN module
 * config, deliberately (celilo#846): the public caddy derives its served hostname
 * set from every row of `web_routes`, so a private route written there would be
 * picked up and served publicly, undoing the privacy this module exists for. The
 * consequence is that no core cleanup can see these routes — only this module can.
 *
 * The provider capability is built directly rather than injected, and that is not
 * a shortcut: `createPrivateWeb` binds the OWNER at construction, so building it
 * with the departing consumer's id is what makes `withdrawConsumer()` incapable
 * of touching anyone else's routes. It is the same scoping that made the old
 * consumer-facing `unregisterRoutes()` safe, now used from the side that owns
 * withdrawal (D11).
 */

import { defineHook } from '@celilo/capabilities';
import type { CaddyInternalConfig } from '../celilo/types';
import { createPrivateWeb } from './private-web-functions';

export default defineHook<CaddyInternalConfig, [], [], 'on_consumer_removed'>({
  hook: 'on_consumer_removed',
  requires: [],
  optional: [],
  handler: async (ctx) => {
    const { config, systems, logger } = ctx;
    // `consumer` is the contract input the framework injects (contracts/v1.ts).
    const consumer = (ctx.consumer as string) ?? '';
    if (!consumer) {
      throw new Error('on_consumer_removed: no consumer given');
    }

    if (!systems[0]?.ipv4_address) {
      throw new Error(
        `on_consumer_removed: no deployed caddy-internal system, so the Caddyfile was NOT re-rendered without '${consumer}'. Its site block is still being served.`,
      );
    }

    const provider = createPrivateWeb({ config, systems, logger, consumerModuleId: consumer });
    await provider.withdrawConsumer();
  },
});
