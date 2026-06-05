/**
 * Caddy `reconcile_routes` hook (ISS-0035).
 *
 * Subscribed to `public_web.routes_changed`: when a consumer registers or
 * unregisters a web route, the framework's dispatcher runs this hook to
 * re-render caddy's Caddyfile from `web_routes`. It calls the SAME
 * `reconcileCaddyfile` that `setup-network` runs on deploy, so the deploy path
 * and the route-change path can never diverge — there is one route→Caddyfile
 * path (ISS-0032).
 *
 * Async by design (the operator chose this): `register_route` emits the event
 * and returns; this hook runs when the dispatcher (`celilo events run`, a
 * systemd unit in production) delivers it. No file transfer happens here — the
 * static assets are already on the caddy host (ISS-0041); we only render blocks.
 */

import { defineHook } from '@celilo/capabilities';
import type { RouteReadView } from '@celilo/capabilities';
import type { CaddyConfig } from '../celilo/types';
import { reconcileCaddyfile } from './reconcile';
import { defaultRemoteExec } from './setup-network';

export default defineHook<CaddyConfig, [], [], 'reconcile_routes'>({
  hook: 'reconcile_routes',
  requires: [],
  optional: [],
  handler: async ({ config, systems, logger, capabilities }) => {
    const caddyIp = systems[0]?.ipv4_address ?? '';
    if (!caddyIp) {
      logger.warn('reconcile_routes: no deployed caddy system found — skipping');
      return {};
    }

    const routeView = (capabilities as Record<string, unknown>).web_routes as
      | RouteReadView
      | undefined;
    const routes = routeView?.getAllRoutes() ?? [];

    const looseConfig = config as unknown as Record<string, unknown>;
    const extraHostnames = Array.isArray(config.hostnames)
      ? (config.hostnames as unknown[]).filter(
          (h): h is string => typeof h === 'string' && h.length > 0,
        )
      : [];

    reconcileCaddyfile({
      routes,
      extraHostnames,
      email: String(looseConfig.acme_email ?? ''),
      acmeCa: String(looseConfig.acme_ca ?? '') || undefined,
      caddyIp,
      remoteExec: defaultRemoteExec,
      logger,
    });

    return {};
  },
});
