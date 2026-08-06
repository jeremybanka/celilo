/**
 * Running a built-in check for a monitor.
 *
 * Deliberately NOT `runAudit`. That runner computes all fourteen categories and
 * needs the whole world injected — proxmox connections, a registry client,
 * secret decryption, a terraform binary — which is the wrong cost and the wrong
 * failure surface for a check that runs every few minutes. A monitor owns one
 * category, so it calls that category directly.
 *
 * Only the categories the MVP schedules are wired. An unwired one fails loudly
 * rather than silently returning no findings, which the reconciler would read
 * as "nothing is wrong".
 */

import type { DbClient } from '../../db/client';
import { auditAbandonedOperations, loadAbandonedOperations } from '../audit/abandoned-operations';
import { loadBackupAuditInfo } from '../audit/backup-source';
import { auditBackups } from '../audit/backups';
import { auditMachinesReachable } from '../audit/machines-reachable';
import type { DriftCategory, DriftFinding } from '../audit/types';
import { probeMachines } from '../machine-probe';

/** Categories a monitor can currently schedule. */
export const SCHEDULABLE_BUILTIN_CHECKS: readonly DriftCategory[] = [
  'machines_reachable',
  'backups',
  'abandoned_operations',
];

export function isSchedulableBuiltin(category: string): category is DriftCategory {
  return (SCHEDULABLE_BUILTIN_CHECKS as readonly string[]).includes(category);
}

export async function runBuiltinCheckForMonitor(
  category: DriftCategory,
  db: DbClient,
): Promise<DriftFinding[]> {
  if (category === 'machines_reachable') {
    return auditMachinesReachable({ results: await probeMachines() });
  }

  // Local DB reads only — cheap enough to run on every sweep, which is
  // the whole reason this category is schedulable and most are not.
  if (category === 'backups') {
    return auditBackups({ modules: loadBackupAuditInfo(db) });
  }

  if (category === 'abandoned_operations') {
    return auditAbandonedOperations({ records: loadAbandonedOperations(db) });
  }

  throw new Error(
    `Built-in check "${category}" is not schedulable yet. Schedulable: ${SCHEDULABLE_BUILTIN_CHECKS.join(', ')}.`,
  );
}
