/**
 * What backup cadence a module actually has.
 *
 * One accessor, deliberately: the drift audit decides whether to ALERT
 * that a backup is stale, and the backup sweep decides whether to RUN
 * one. If those two read the manifest differently, a module can be
 * alerted-on-but-never-backed-up — an alert no human action can clear.
 *
 * Absent means `daily`, not `manual`. Treating "the author didn't say"
 * as "never check and never run" is what let celilo-mgmt go 55 days
 * without a backup and forgejo and signal go without one entirely, all
 * silently. Opting out is a decision worth writing down, so it takes an
 * explicit `schedule: manual`.
 */

import type { ModuleManifest } from '../manifest/schema';

export type BackupSchedule = 'hourly' | 'daily' | 'weekly' | 'monthly' | 'manual';

/** Used when a manifest declares an `on_backup` hook but no cadence. */
export const DEFAULT_BACKUP_SCHEDULE: BackupSchedule = 'daily';

export function effectiveBackupSchedule(manifest: ModuleManifest): BackupSchedule {
  const declared = manifest.backup?.schedule;
  switch (declared) {
    case 'hourly':
    case 'daily':
    case 'weekly':
    case 'monthly':
    case 'manual':
      return declared;
    default:
      return DEFAULT_BACKUP_SCHEDULE;
  }
}
