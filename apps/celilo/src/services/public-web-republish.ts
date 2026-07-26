/**
 * Restore consumer content after a public_web provider redeploy.
 *
 * A provider redeploy destroys the provider's host and rebuilds it, taking
 * `/srv/www` with it. The consumers' `web_routes` rows survive — they belong to
 * the consumer modules, not the provider — so the rebuilt provider renders
 * `root * /srv/www/<slug>` for directories that no longer exist and every
 * static site 404s. Nothing re-uploaded the assets; an operator had to redeploy
 * each consumer by hand and there was no signal telling them to.
 *
 * The fix is to do exactly what that operator did: after a provider deploy
 * lands, re-run `on_install` for every module holding a STATIC route.
 * `publishStaticSite` is idempotent (it upserts the route and re-tars the
 * source dir), so the re-run re-registers the route and refills the fresh
 * `/srv/www/<slug>`.
 *
 * Reverse-proxy consumers are skipped: they keep no state on the provider host,
 * so re-running them buys nothing and only widens the blast radius.
 *
 * ponytail: re-runs every static consumer unconditionally rather than probing
 * which /srv/www/<slug> directories are actually missing — O(static consumers)
 * per provider deploy, currently a handful. If a large fleet makes provider
 * deploys slow, probe the provider host first and re-run only the misses.
 */

import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { webRoutes } from '../db/schema';
import { createConsoleLogger } from '../hooks/logger';
import { runNamedHook } from '../hooks/run-named-hook';
import type { ModuleManifest } from '../manifest/schema';

export interface RepublishFailure {
  moduleId: string;
  error: string;
}

export interface RepublishResult {
  /** False when the deployed module isn't a public_web provider. */
  ran: boolean;
  /** Consumer modules whose on_install was re-run successfully. */
  republished: string[];
  failures: RepublishFailure[];
}

export function providesPublicWeb(manifest: ModuleManifest): boolean {
  return (manifest.provides?.capabilities ?? []).some((c) => c.name === 'public_web');
}

export interface RepublishDeps {
  providerModuleId: string;
  manifest: ModuleManifest;
  db: DbClient;
  /** Injectable for tests. */
  runHook?: typeof runNamedHook;
}

export async function republishStaticWebConsumers(deps: RepublishDeps): Promise<RepublishResult> {
  const { providerModuleId, manifest, db, runHook = runNamedHook } = deps;

  if (!providesPublicWeb(manifest)) {
    return { ran: false, republished: [], failures: [] };
  }

  const staticRoutes = db.select().from(webRoutes).where(eq(webRoutes.type, 'static')).all();
  const consumerIds = [
    ...new Set(staticRoutes.map((r) => r.moduleId).filter((id) => id !== providerModuleId)),
  ];

  const republished: string[] = [];
  const failures: RepublishFailure[] = [];

  for (const moduleId of consumerIds) {
    const logger = createConsoleLogger(moduleId, 'on_install');
    const result = await runHook(moduleId, 'on_install', db, logger, {});
    if (result.success) {
      republished.push(moduleId);
    } else {
      failures.push({ moduleId, error: result.error ?? 'unknown error' });
    }
  }

  return { ran: true, republished, failures };
}
