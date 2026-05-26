/**
 * Build the canonical config map a hook script sees.
 *
 * Every code path that runs a hook (deploy / health_check / on_uninstall /
 * `module run-hook`) needs to assemble the same config shape; without a
 * single source of truth the implementations drift and hooks see
 * subtly-different state depending on which command invoked them. The
 * concrete bug that motivated this helper: caddy's `on_uninstall` hook
 * skipped its DNAT cleanup because `runNamedHook` (a recently-extracted
 * helper) didn't apply the `target_ip` fallback that
 * `capability-loader.ts:loadModuleConfig` had — same shape, different
 * code, easy to miss.
 *
 * The shape:
 *   - Every row from `module_configs`, parsed from `valueJson` via
 *     the shared `parseStoredConfigValue` helper. This preserves the
 *     types declared in each module's manifest: `number` reads as
 *     `number`, `boolean` as `boolean`, complex types as their
 *     parsed JSON shape. Pre-Defect-1, this path returned raw strings
 *     for primitives (because `valueJson` was NULL for them); that
 *     broke capability calls like `firewall.exposeService({ports:[...]})`
 *     that did a `typeof === 'number'` check downstream. Fixed in
 *     v2 by always populating valueJson on write.
 *   - If `target_ip` isn't in the row set, look up the deployment
 *     machine and inject both `target_ip` AND `ip.primary` from
 *     `machines.ipAddress`. Two keys because consumers historically used
 *     either name (e.g. caddy's `setup-network.ts` checks
 *     `target_ip || ip.primary`); fixing the drift means filling both.
 *
 * Container deploys write `target_ip` into `module_configs` explicitly
 * during generate/deploy, so the fallback only fires for machine
 * deploys (existing iron, no terraform — what every e2e test uses).
 */
import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { machines, moduleConfigs, moduleInfrastructure } from '../db/schema';
import { parseStoredConfigValue } from '../services/module-config';

export async function loadHookConfigMap(
  moduleId: string,
  db: DbClient,
): Promise<Record<string, unknown>> {
  const configRecords = db
    .select()
    .from(moduleConfigs)
    .where(eq(moduleConfigs.moduleId, moduleId))
    .all();

  const configMap: Record<string, unknown> = {};
  for (const c of configRecords) {
    configMap[c.key] = parseStoredConfigValue(c);
  }

  if (configMap.target_ip) return configMap;

  const infra = db
    .select()
    .from(moduleInfrastructure)
    .where(eq(moduleInfrastructure.moduleId, moduleId))
    .get();
  if (!infra?.machineId) return configMap;

  const machine = db.select().from(machines).where(eq(machines.id, infra.machineId)).get();
  if (!machine) return configMap;

  configMap.target_ip = machine.ipAddress;
  configMap['ip.primary'] = machine.ipAddress;
  return configMap;
}
