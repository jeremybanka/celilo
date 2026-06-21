/**
 * `celilo module upgrade <name>` — the build-bus CD verb (ISS-0138,
 * v2/BUILD_BUS.md).
 *
 * The one verb that rolls out a new version of an installed module:
 *
 *   registry-latest → update (refresh def) → [backup, posture-gated]
 *                   → deploy (idempotent) → verify
 *
 * `module update` refreshes the stored definition; `module deploy` applies it;
 * `module upgrade` is the safe compound of both, used by the CD poll (ISS-0139)
 * and by operators. Fast/safe posture is derived (deploy-posture.ts): a low-risk
 * revision/patch skips the backup, a minor/major backs up first.
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { modules } from '../../db/schema';
import type { ModuleManifest } from '../../manifest/schema';
import { RegistryClient } from '../../registry/client';
import { createModuleBackup } from '../../services/backup-create';
import { type UpgradePolicy, resolveDeployPosture } from '../../services/deploy-posture';
import { runModuleHealthCheck } from '../../services/health-runner';
import { getModuleConfigValue } from '../../services/module-config';
import { deployModule } from '../../services/module-deploy';
import { getArg, getFlag } from '../parser';
import { log } from '../prompts';
import type { CommandResult } from '../types';
import { classifyVersionChange, fetchAndUpdate } from './module-update';

const VALID_POLICIES: readonly UpgradePolicy[] = ['by-semver', 'always-safe', 'always-fast'];

/**
 * Pick the effective upgrade policy. Pure (Rule 10): operator config override
 * wins over the manifest default; an unknown/absent value falls back to
 * `by-semver`.
 */
export function pickUpgradePolicy(
  fromConfig: string | undefined,
  fromManifest: string | undefined,
): UpgradePolicy {
  const candidate = fromConfig ?? fromManifest;
  return VALID_POLICIES.includes(candidate as UpgradePolicy)
    ? (candidate as UpgradePolicy)
    : 'by-semver';
}

export async function handleModuleUpgrade(
  args: string[],
  flags: Record<string, string | boolean> = {},
): Promise<CommandResult> {
  const moduleId = getArg(args, 0);
  if (!moduleId) {
    return { success: false, error: 'Module name required\n\nUsage: celilo module upgrade <name>' };
  }

  const db = getDb();
  const mod = db.select().from(modules).where(eq(modules.id, moduleId)).get();
  if (!mod) {
    return { success: false, error: `Module not found: ${moduleId}` };
  }

  // 1. Is there a newer version on the registry?
  const client = new RegistryClient(getFlag(flags, 'registry', '') || undefined);
  const entries = await client.getIndex(moduleId);
  const latest = entries.length > 0 ? client.latestVersion(entries) : null;
  if (!latest) {
    return { success: false, error: `${moduleId} is not on the registry — nothing to upgrade to.` };
  }
  const change = classifyVersionChange(mod.version, latest.vers);
  if (change === 'up-to-date' || change === 'ahead') {
    return { success: true, message: `${moduleId} is already up to date (${mod.version}).` };
  }

  // 2. Resolve deploy posture.
  const manifest = mod.manifestData as ModuleManifest;
  const configPolicy = getModuleConfigValue(moduleId, 'upgrade_policy');
  const modulePolicy = pickUpgradePolicy(
    typeof configPolicy?.value === 'string' ? configPolicy.value : undefined,
    (manifest as ModuleManifest & { upgrade_policy?: string }).upgrade_policy,
  );
  // The per-release `deploy_posture` override lives in the .netapp release
  // metadata; reading it requires fetching the package first. Deferred — the
  // classifier already supports it (deploy-posture.ts) and no app stamps it yet.
  const { posture, reason } = resolveDeployPosture({
    installed: mod.version,
    next: latest.vers,
    releasePosture: null,
    modulePolicy,
  });
  log.info(`Upgrading ${moduleId} ${mod.version} → ${latest.vers} (${posture} — ${reason})`);

  // 3. Refresh the stored definition to the new version.
  const updated = await fetchAndUpdate(client, moduleId, latest.vers, db, flags);
  if (updated.status !== 'success') {
    const why = updated.status === 'failed' ? updated.error : updated.reason;
    return { success: false, error: `Update failed for ${moduleId}: ${why}` };
  }

  // 4. Safe posture → back up the running instance before deploying (when it has
  //    an on_backup hook; absent = nothing to back up, proceed with a warning).
  if (posture === 'safe') {
    if (manifest.hooks?.on_backup) {
      const backup = await createModuleBackup(moduleId);
      if (!backup.success) {
        return {
          success: false,
          error: `Pre-upgrade backup failed for ${moduleId}: ${backup.error}`,
        };
      }
      log.success(`Backed up ${moduleId} before deploy`);
    } else {
      log.warn(`${moduleId} has no on_backup hook — proceeding without a pre-upgrade backup`);
    }
  }

  // 5. Deploy (idempotent) — applies the refreshed definition.
  const deployed = await deployModule(moduleId, db, {});
  if (!deployed.success) {
    return {
      success: false,
      error: `Deploy failed for ${moduleId} (now at ${latest.vers}): ${deployed.error}`,
    };
  }

  // 6. Verify via the module's health hook.
  const health = await runModuleHealthCheck(moduleId, db, {});
  if (health.status === 'unhealthy' || health.status === 'error') {
    return {
      success: false,
      error: `Upgraded ${moduleId} to ${latest.vers} but post-deploy verify failed (health: ${health.status}${health.error ? ` — ${health.error}` : ''}).`,
    };
  }
  const verifyNote = health.status === 'degraded' ? ' (health: degraded)' : '';

  return {
    success: true,
    message: `Upgraded ${moduleId} ${mod.version} → ${latest.vers} (${posture}); verified${verifyNote}.`,
  };
}
