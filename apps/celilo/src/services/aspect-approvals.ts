/**
 * Aspect approvals — operator consent for a module's base-module aspect.
 *
 * Per v2/CELILO_BASE.md D2: when an operator imports a module that
 * declares a `base_module_aspect`, they consent to that aspect's
 * scope (applicable_zones + triggers) ONCE at import time. The
 * consent is recorded in the `aspect_approvals` table and consulted
 * before any aspect fan-out.
 *
 * D7 adds upgrade-scope detection: if a module version upgrade
 * changes `applicable_zones` or `triggers`, the new version's
 * scope_hash will differ from the prior approval's, signaling the
 * framework that re-approval is required. Aspect-content-only
 * changes (e.g., the Ansible role file got updated) DON'T change
 * the scope_hash; they're allowed without re-prompting.
 *
 * The scope hash is a stable SHA-256 over the sorted JSON of the
 * scope fields. Sorting matters: `[a, b]` and `[b, a]` should yield
 * the same hash because zone order and trigger order don't carry
 * semantic meaning.
 */

import { createHash, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { getDb } from '../db/client';
import { aspectApprovals } from '../db/schema';
import type { BaseModuleAspect } from '../manifest/schema';

type DbClient = ReturnType<typeof getDb>;

/**
 * Compute a stable SHA-256 hash of the aspect's scope fields.
 *
 * The hash covers `applicable_zones` and `triggers` only — these
 * are the fields the operator consents to. `ansible_role` is NOT
 * part of the scope (a module author updating the role content
 * within the approved zone set is normal evolution, captured by
 * `on_aspect_change` rather than re-approval).
 *
 * Sorted so order doesn't affect the hash.
 */
export function computeAspectScopeHash(aspect: BaseModuleAspect): string {
  const sortedZones = [...aspect.applicable_zones].sort();
  const sortedTriggers = [...aspect.triggers].sort();
  const canonical = JSON.stringify({
    applicable_zones: sortedZones,
    triggers: sortedTriggers,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Look up an existing approval for a (moduleId, version) pair.
 * Returns the row if present, undefined otherwise.
 */
export function findAspectApproval(
  moduleId: string,
  version: string,
  db: DbClient,
): typeof aspectApprovals.$inferSelect | undefined {
  return db
    .select()
    .from(aspectApprovals)
    .where(and(eq(aspectApprovals.moduleId, moduleId), eq(aspectApprovals.version, version)))
    .get();
}

/**
 * Record operator approval for a module version's base-module
 * aspect. Caller is responsible for verifying that an approval
 * doesn't already exist (the unique constraint will reject
 * duplicates, but callers should check first to provide a clear
 * error path).
 *
 * @param approver - operator identifier (e.g., $USER). Null when
 *   --accept-aspects is used in a context with no USER, or when
 *   approval is automated.
 */
export function recordAspectApproval(args: {
  moduleId: string;
  version: string;
  scopeHash: string;
  approver: string | null;
  db: DbClient;
}): typeof aspectApprovals.$inferSelect {
  const row = {
    id: randomUUID(),
    moduleId: args.moduleId,
    version: args.version,
    scopeHash: args.scopeHash,
    approver: args.approver,
  };
  args.db.insert(aspectApprovals).values(row).run();
  return args.db
    .select()
    .from(aspectApprovals)
    .where(eq(aspectApprovals.id, row.id))
    .get() as typeof aspectApprovals.$inferSelect;
}

/**
 * Check whether the current (moduleId, version) has an approval
 * whose scope matches the manifest's declared aspect. Returns:
 *   - 'approved': there's an approval and its scope_hash matches
 *   - 'scope_changed': there's an approval but the manifest's
 *     scope is different (D7 — re-approval required before aspects
 *     fan out under the new scope)
 *   - 'no_approval': no approval row for this version
 */
export function checkAspectApproval(
  moduleId: string,
  version: string,
  aspect: BaseModuleAspect,
  db: DbClient,
): 'approved' | 'scope_changed' | 'no_approval' {
  const existing = findAspectApproval(moduleId, version, db);
  if (!existing) return 'no_approval';
  const currentHash = computeAspectScopeHash(aspect);
  return existing.scopeHash === currentHash ? 'approved' : 'scope_changed';
}
