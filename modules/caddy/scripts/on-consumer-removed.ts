/**
 * Caddy `on_consumer_removed` hook (openspec/changes/consumer-removal-cleanup).
 *
 * A module that published a site or a proxy through caddy is being removed.
 * Re-render the Caddyfile without its routes and reclaim its `/srv/www/<slug>`
 * asset roots.
 *
 * This replaces `services/web-route-cleanup.ts`, which did the same job from
 * CORE, calling the `public_web` capability by name — one capability, hard-coded
 * into the removal path, with every other provider left untold. It also replaces
 * the consumers' own `unregister_routes()` calls (D12): withdrawal is the
 * provider's job, and two paths that can disagree is how a route came to be
 * served for a module that no longer existed.
 *
 * Renders as if the consumer were already gone, rather than deleting first and
 * reconciling after (D4). celilo drops the rows when the hook returns — via the
 * FK cascade on `modules.id` — so a failure here leaves the registry and the box
 * agreeing that the route is still there, which is the state an operator can act
 * on. The other order gives a registry saying it is gone over a box still
 * serving it, with nothing to explain the difference.
 */

import { defineHook, execRunner, runAppCommand, shellEscape } from '@celilo/capabilities';
import type { RouteReadView } from '@celilo/capabilities';
import type { CaddyConfig } from '../celilo/types';
import { reconcileCaddyfile } from './reconcile';

export default defineHook<CaddyConfig, [], [], 'on_consumer_removed'>({
  hook: 'on_consumer_removed',
  requires: [],
  optional: [],
  handler: async (ctx) => {
    const { config, systems, logger, capabilities } = ctx;
    // `consumer` is the contract input the framework injects (contracts/v1.ts).
    const consumer = (ctx.consumer as string) ?? '';
    if (!consumer) {
      throw new Error('on_consumer_removed: no consumer given');
    }

    const caddyIp = systems[0]?.ipv4_address ?? '';
    if (!caddyIp) {
      throw new Error(
        `on_consumer_removed: no deployed caddy system, so the Caddyfile was NOT re-rendered without '${consumer}'.`,
      );
    }

    // The framework's read-only view of `web_routes` — the same one
    // `reconcile_routes` uses, so the removal path and the route-change path
    // render through one code path and cannot diverge (ISS-0032).
    const routeView = (capabilities as Record<string, unknown>).web_routes as
      | RouteReadView
      | undefined;
    if (!routeView) {
      throw new Error(
        `on_consumer_removed: no web_routes view was injected, so the Caddyfile was NOT re-rendered without '${consumer}'. Its site block is still being served.`,
      );
    }

    const departing = routeView.getRoutes(consumer);
    if (departing.length === 0) {
      logger.info(`No routes registered by '${consumer}'`);
      return;
    }

    const looseConfig = config as unknown as Record<string, unknown>;
    const extraHostnames = Array.isArray(config.hostnames)
      ? (config.hostnames as unknown[]).filter(
          (h): h is string => typeof h === 'string' && h.length > 0,
        )
      : [];

    reconcileCaddyfile({
      routes: routeView.getAllRoutes().filter((r) => r.moduleId !== consumer),
      extraHostnames,
      email: String(looseConfig.acme_email ?? ''),
      acmeCa: String(looseConfig.acme_ca ?? '') || undefined,
      caddyIp,
      run: execRunner,
      logger,
    });

    // escape-hatch: reclaiming a departed consumer's static web root. No
    // capability owns asset-root teardown, and it is neither desired-state nor a
    // service action. Best-effort — a stale directory serves nothing once the
    // site block is gone, so it must not fail the withdrawal.
    for (const slug of departing.filter((r) => r.type === 'static').map((r) => r.slug)) {
      const dir = `/srv/www/${slug}`;
      const result = runAppCommand(
        { ipv4_address: caddyIp },
        `rm -rf ${shellEscape(dir)}`,
        execRunner,
        { timeoutMs: 30_000 },
      );
      if (result.ok) {
        logger.info(`Reclaimed ${dir}`);
      } else {
        logger.warn(`Could not remove ${dir} (continuing): ${result.stderr || result.stdout}`);
      }
    }

    logger.success(`Caddyfile re-rendered without ${departing.length} route(s) from '${consumer}'`);
  },
});
