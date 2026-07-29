/**
 * Reading the module roster for the health-coverage check.
 *
 * Split out from `health-coverage.ts` so that the decision — which modules
 * count as unobserved — stays pure and testable, while the query that feeds it
 * lives here. See Rule 2.3.
 */

import { eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client';
import { modules, monitors } from '../../db/schema';
import type { ModuleManifest } from '../../manifest/schema';
import type { ModuleCoverageInput } from './health-coverage';

export function loadModuleCoverage(db: DbClient): ModuleCoverageInput[] {
  const monitored = new Set(
    db
      .select({ target: monitors.target })
      .from(monitors)
      .where(eq(monitors.enabled, true))
      .all()
      .map((row) => row.target),
  );

  return db
    .select({ id: modules.id, state: modules.state, manifestData: modules.manifestData })
    .from(modules)
    .all()
    .map((module) => {
      const manifest = module.manifestData as ModuleManifest;
      return {
        id: module.id,
        state: module.state,
        hasHealthCheckHook: Boolean(manifest.hooks?.health_check),
        hasEnabledMonitor: monitored.has(module.id),
      };
    });
}
