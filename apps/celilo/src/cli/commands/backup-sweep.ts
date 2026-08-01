/**
 * `celilo backup sweep` — one pass of the scheduled backup runner.
 *
 * Invoked by the event-bus dispatcher on `timer.tick.1h`, not by a human. It is
 * a normal command so the dispatcher's existing subprocess isolation, retry,
 * and timeout apply unchanged.
 *
 * Thin adapter (Rule 10.5): compose the real dependencies, call runBackupSweep,
 * report counts.
 */

import {
  createModuleBackup,
  findBackupEligibleModules,
  isBackupDue,
} from '../../services/backup-create';
import { pruneBackupsForModule } from '../../services/backup-retention';
import { type BackupSweepReport, runBackupSweep } from '../../services/backup-sweep';
import type { CommandResult } from '../types';

export async function handleBackupSweep(): Promise<CommandResult> {
  const report = await runBackupSweep({
    listEligible: () =>
      findBackupEligibleModules().map(({ module, manifest }) => ({ id: module.id, manifest })),
    isDue: (moduleId, schedule) => isBackupDue(moduleId, schedule),
    backup: (moduleId) => createModuleBackup(moduleId),
    prune: async ({ id, manifest }) => {
      const retention = manifest.backup?.retention;
      if (!retention) return;
      await pruneBackupsForModule(id, {
        count: retention.count,
        maxAgeDays: retention.max_age_days,
      });
    },
  });

  const summary = formatReport(report);
  if (report.failures.length > 0) {
    return { success: false, error: summary };
  }
  return { success: true, message: summary };
}

/**
 * A quiet sweep stays quiet: counts that are zero are omitted. But a failure or
 * a lock-skip is always named, never aggregated away — "0 backed up" and
 * nothing else is indistinguishable from "nothing was due", which is exactly
 * how a backup runner that has silently stopped working looks.
 */
function formatReport(report: BackupSweepReport): string {
  const parts = [`${report.backedUp.length} backed up`];
  if (report.skippedNotDue.length > 0) parts.push(`${report.skippedNotDue.length} not due`);
  if (report.skippedManual.length > 0) parts.push(`${report.skippedManual.length} manual`);
  if (report.skippedLocked.length > 0) parts.push(`${report.skippedLocked.length} locked`);
  if (report.failures.length > 0) parts.push(`${report.failures.length} FAILED`);

  const lines = [`backup sweep: ${parts.join(', ')}`];
  for (const moduleId of report.skippedLocked) {
    lines.push(`  skipped ${moduleId}: another operation is in flight — retrying next tick`);
  }
  for (const failure of report.failures) {
    lines.push(`  FAILED ${failure.moduleId}: ${failure.error}`);
  }
  return lines.join('\n');
}
