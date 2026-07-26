/**
 * Route cleanup on module removal — the consumer half of ISS-0035.
 *
 * `register_route` / `unregister_routes` emit `public_web.routes_changed`, and
 * the provider's `reconcile_routes` subscription re-renders its config from
 * `web_routes`. But `unregister_routes` is only reachable from a module's own
 * `on_uninstall` teardown script, and most consumers don't define one —
 * celilo-website, celilo-registry, celilo-apt-repo and celilo-mgmt all publish
 * a site and have no teardown. For those, `module remove` deleted the route
 * rows through the FK cascade on `modules.id` and emitted NOTHING, so the
 * provider never learned the route was gone: the rendered Caddyfile kept a site
 * block for a module that no longer exists, and `/srv/www/<slug>` was orphaned.
 *
 * The fix lives here rather than in each module's teardown script for the usual
 * reason: one call site in `performModuleRemove` covers every consumer and
 * can't be forgotten by the next one. Modules that DO define an `on_uninstall`
 * calling `unregister_routes` still win — their hook runs first and this
 * becomes a no-op (zero owned routes).
 *
 * Everything here is best-effort. A failed asset `rm` or an undelivered
 * reconcile is reported as a warning, never a thrown error: a stuck provider is
 * no reason to strand a module in a half-removed state.
 */

import { execRunner, runAppCommand, shellEscape } from '@celilo/capabilities';
import type { Runner } from '@celilo/capabilities';
import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { capabilities, webRoutes } from '../db/schema';
import { loadHookConfigMap } from '../hooks/load-hook-config';
import { emitWebRoutesChangedAndWait } from './celilo-events';

export interface WebRouteCleanupResult {
  routesRemoved: number;
  /** Asset roots actually deleted from the provider host. */
  assetDirsRemoved: string[];
  /** Non-fatal problems, for the caller to log. Never thrown. */
  warnings: string[];
}

export interface WebRouteCleanupDeps {
  moduleId: string;
  db: DbClient;
  /** Injectable remote runner — tests pass a mock. */
  run?: Runner;
  /** Injectable event emit + wait — tests pass a stub. */
  emitAndWait?: typeof emitWebRoutesChangedAndWait;
}

/**
 * The provider host that owns `/srv/www` — the same `config.target_ip` the
 * public_web capability uses for its asset uploads.
 */
async function resolvePublicWebHostIp(db: DbClient): Promise<string | undefined> {
  const providers = db
    .select()
    .from(capabilities)
    .where(eq(capabilities.capabilityName, 'public_web'))
    .all();
  const provider = providers[0];
  if (!provider) return undefined;

  const config = await loadHookConfigMap(provider.moduleId, db);
  // target_ip may carry a CIDR suffix; the capability strips it the same way.
  return String(config.target_ip ?? '').split('/')[0] || undefined;
}

/**
 * Delete a module's web routes, reclaim its static asset roots, and tell the
 * provider to reconcile. Returns counts + warnings; never throws.
 */
export async function cleanupWebRoutesForModule(
  deps: WebRouteCleanupDeps,
): Promise<WebRouteCleanupResult> {
  const { moduleId, db, run = execRunner, emitAndWait = emitWebRoutesChangedAndWait } = deps;

  const owned = db.select().from(webRoutes).where(eq(webRoutes.moduleId, moduleId)).all();
  if (owned.length === 0) {
    // Either the module never registered a route, or its own on_uninstall
    // already called unregister_routes (which emitted and reconciled). Nothing
    // to do — and importantly, no event, so we don't trigger a redundant
    // reconcile on every module removal.
    return { routesRemoved: 0, assetDirsRemoved: [], warnings: [] };
  }

  const warnings: string[] = [];
  const assetDirsRemoved: string[] = [];

  const staticSlugs = owned.filter((r) => r.type === 'static').map((r) => r.slug);
  if (staticSlugs.length > 0) {
    const providerIp = await resolvePublicWebHostIp(db);
    if (!providerIp) {
      warnings.push(
        `No public_web provider host found — left ${staticSlugs.length} asset dir(s) in /srv/www on disk`,
      );
    } else {
      for (const slug of staticSlugs) {
        const dir = `/srv/www/${slug}`;
        // escape-hatch: reclaiming a consumer's static web root on the provider
        // host. No capability owns asset-root teardown, and it is neither
        // desired-state nor a service action.
        const result = runAppCommand(
          { ipv4_address: providerIp },
          `rm -rf ${shellEscape(dir)}`,
          run,
          { timeoutMs: 30_000 },
        );
        if (result.ok) {
          assetDirsRemoved.push(dir);
        } else {
          warnings.push(
            `Failed to remove ${dir} on ${providerIp} (continuing): ${result.stderr || result.stdout || 'unknown'}`,
          );
        }
      }
    }
  }

  db.delete(webRoutes).where(eq(webRoutes.moduleId, moduleId)).run();

  // Same signal a consumer's own unregister_routes emits. Unlike the deploy
  // path (ISS-0081), an undelivered reconcile here is a warning, not a
  // failure — removal must complete regardless.
  const reconcile = await emitAndWait(moduleId);
  if (reconcile.noDispatcher) {
    warnings.push(
      `Routes for ${moduleId} were deleted but no event dispatcher is running, so the public_web provider has not reconciled — it is still serving the removed route(s) until its next reconcile.`,
    );
  } else if (reconcile.timedOut) {
    warnings.push(
      `public_web provider did not confirm the route removal within the deadline (${reconcile.succeeded} ok, ${reconcile.failed} failed of ${reconcile.events} event(s)).`,
    );
  } else if (reconcile.failed > 0) {
    warnings.push(
      `public_web provider failed to apply the route removal (${reconcile.failed} delivery failure(s)) — it may still be serving the removed route(s).`,
    );
  } else if (reconcile.events > 0 && reconcile.succeeded === 0) {
    warnings.push(
      `Routes for ${moduleId} were deleted but NO provider reconciled — the provider has no reconcile_routes subscription, so the removed route(s) may still be served.`,
    );
  }

  return { routesRemoved: owned.length, assetDirsRemoved, warnings };
}
