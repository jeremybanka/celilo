/**
 * Caddy route reconcile (ISS-0035 / ISS-0032).
 *
 * The single place that turns celilo's durable `web_routes` registry into
 * caddy's running config. Called from BOTH caddy's own deploy (on_install /
 * setup-network) AND the `public_web.routes_changed` subscription, so the two
 * can never diverge — there is exactly one path from routes to a live Caddyfile.
 *
 * `web_routes` is the source of truth for WHICH hostnames caddy serves: the
 * served set is `distinct(routes.hostname) ∪ extra_hostnames`. `extra_hostnames`
 * covers hostnames served with no route behind them (a landing page, or a cert
 * pre-warm before the app lands). There is no separate denormalized hostname
 * list to drift (ISS-0032).
 */

import { applyRenderedConfig, generateCaddyfile } from '@celilo/capabilities';
import type { HookLogger, Runner, WebRoute } from '@celilo/capabilities';

/** Where caddy reads its config; the reconcile writes the full rendered file here. */
export const CADDYFILE_PATH = '/etc/caddy/Caddyfile';

/**
 * The served-hostname set: distinct route hostnames (in first-seen order, so
 * the first registered route's hostname stays the canonical default) followed
 * by any `extra_hostnames` not already covered by a route.
 */
export function servedHostnames(routes: WebRoute[], extraHostnames: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const route of routes) {
    if (route.hostname && !seen.has(route.hostname)) {
      seen.add(route.hostname);
      out.push(route.hostname);
    }
  }
  for (const hostname of extraHostnames) {
    if (hostname && !seen.has(hostname)) {
      seen.add(hostname);
      out.push(hostname);
    }
  }
  return out;
}

export interface ReconcileDeps {
  /** The full web-route table (from the injected read-only `web_routes` view). */
  routes: WebRoute[];
  /** Hostnames served with no route behind them (landing page / cert pre-warm). */
  extraHostnames: string[];
  email: string;
  acmeCa?: string;
  /** Caddy's own host IP — where the Caddyfile is shipped. */
  caddyIp: string;
  /** Injectable runner for the converge primitive (tests pass a mock). */
  run: Runner;
  logger: HookLogger;
}

/**
 * Render the Caddyfile from the REAL routes + the served-hostname set and ship
 * it to the caddy host. Returns the served hostnames so the caller can drive
 * DNS registration + the ACME-cert wait over the exact same set.
 *
 * This is what replaces `generateCaddyfile([], { config.hostnames })` — the
 * empty-routes call that rendered every site as a placeholder and caused the
 * ISS-0032 outage on a caddy redeploy.
 */
export function reconcileCaddyfile(deps: ReconcileDeps): string[] {
  const { routes, extraHostnames, email, acmeCa, caddyIp, run, logger } = deps;

  const hostnames = servedHostnames(routes, extraHostnames);
  if (hostnames.length === 0) {
    // Not an error — this is the state after the last consumer is removed
    // from a caddy with no extra_hostnames. We converge a route-less config
    // so caddy stops serving the sites that are gone. Throwing here left the
    // stale Caddyfile live, which is the worst outcome: the operator thinks
    // the site is removed and it is still up.
    logger.warn('Caddy has no served hostnames — converging a route-less config');
  }

  const caddyfile = generateCaddyfile(routes, {
    hostnames,
    email,
    acmeCa: acmeCa || undefined,
  });
  // Converge the rendered Caddyfile: write it, validate, hot-reload via the admin
  // API, roll back on failure — one atomic on-box step owned by the primitive.
  const result = applyRenderedConfig({
    target: { ipv4_address: caddyIp },
    path: CADDYFILE_PATH,
    content: caddyfile,
    validate: 'caddy validate --config {path} --adapter caddyfile',
    apply: 'caddy reload --config {path} --force',
    runner: run,
    timeoutMs: 30_000,
  });
  if (!result.ok) {
    throw new Error(`Caddyfile converge failed: ${result.stderr || result.stdout || 'unknown'}`);
  }
  logger.success(
    `Caddyfile reconciled: ${hostnames.length} hostname(s), ${routes.length} route(s)`,
  );

  return hostnames;
}
