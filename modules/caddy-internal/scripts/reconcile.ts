/**
 * The single path from the stored route table to a live Caddyfile.
 *
 * Called from BOTH the deploy hook and every `private_web` call, so the two can
 * never diverge — the same defect (ISS-0032) that made caddy's redeploy clobber
 * its registered routes is available here for free if there are two paths.
 *
 * Unlike caddy, a route change reconciles SYNCHRONOUSLY inside the capability
 * call rather than through an event subscription. caddy is asynchronous because
 * `register_route` fires `public_web.routes_changed` and the dispatcher
 * delivers it; there is no such event for `private_web`, and inventing one to
 * reproduce the delay would only mean a consumer's `registerReverseProxy`
 * returned before the route was live.
 */

import { applyRenderedConfig } from '@celilo/capabilities';
import type { HookLogger, Runner } from '@celilo/capabilities';
import { CADDYFILE_PATH, type PrivateRoute, renderCaddyfile } from './private-routes';

export interface ReconcileDeps {
  routes: PrivateRoute[];
  hostnames: string[];
  /**
   * The ingress host's OWN address (its dmz IP) — where the Caddyfile is
   * shipped. Deliberately not called `ingressIp`: since celilo#879 that name
   * means the firewall's `internal`-subnet DNAT address, which is a different
   * address on a different box.
   */
  systemIp: string;
  run: Runner;
  logger: HookLogger;
}

/** Render the Caddyfile from the route table and converge it on the host. */
export function reconcileCaddyfile(deps: ReconcileDeps): void {
  const { routes, hostnames, systemIp, run, logger } = deps;

  if (!systemIp) {
    throw new Error(
      'caddy-internal: no deployed system, so there is no host to converge the Caddyfile on. Deploy the module before registering routes.',
    );
  }

  const result = applyRenderedConfig({
    target: { ipv4_address: systemIp },
    path: CADDYFILE_PATH,
    content: renderCaddyfile(routes, hostnames),
    validate: 'caddy validate --config {path} --adapter caddyfile',
    apply: 'caddy reload --config {path} --force',
    runner: run,
    timeoutMs: 30_000,
  });
  if (!result.ok) {
    throw new Error(
      `caddy-internal: Caddyfile converge failed: ${result.stderr || result.stdout || 'unknown'}`,
    );
  }
  logger.success(
    `caddy-internal: ${hostnames.length} hostname(s), ${routes.length} route(s) reconciled`,
  );
}
