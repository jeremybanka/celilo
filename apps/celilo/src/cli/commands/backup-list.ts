/**
 * Backup List Command
 * Lists available backups with metadata.
 */

import type { Backup } from '../../db/schema';
import {
  formatSize,
  getBackup,
  listBackups,
  loadBackupHistory,
} from '../../services/backup-metadata';
import { getBackupStorage } from '../../services/backup-storage';
import { celiloIntro } from '../prompts';
import type { CommandResult } from '../types';

/**
 * Format a timestamp as a human-friendly relative string.
 * Uses relative terms for recent backups and dates for older ones.
 */
function formatRelativeDate(date: Date, now: number = Date.now()): string {
  const diffMs = now - date.getTime();
  const diffMins = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMs / 3_600_000);
  const diffDays = Math.floor(diffMs / 86_400_000);

  if (diffMins < 1) return 'just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays === 1) return 'yesterday';
  if (diffDays < 7) return `${diffDays} days ago`;
  if (diffDays < 14) return 'last week';
  if (diffDays < 30) return `${Math.floor(diffDays / 7)} weeks ago`;
  if (diffDays < 60) return 'last month';
  return `${Math.floor(diffDays / 30)} months ago`;
}

/**
 * Show detailed info for a single backup
 */
function showBackupDetail(backupId: string): CommandResult {
  const backup = getBackup(backupId);
  if (!backup) {
    return { success: false, error: `Backup not found: ${backupId}` };
  }

  const storage = getBackupStorage(backup.storageId);
  const isSystem = backup.backupType === 'system_state';

  console.log('');
  console.log(`  ID:             ${backup.id}`);
  console.log(`  Short ID:       ${backup.id.substring(0, 8)}`);
  if (backup.name) {
    console.log(`  Name:           ${backup.name}`);
  }
  console.log(`  Type:           ${isSystem ? 'System State' : 'Module Data'}`);
  if (!isSystem) {
    console.log(`  Module:         ${backup.moduleId ?? 'unknown'}`);
  }
  if (backup.moduleVersion) {
    console.log(`  Module Version: ${backup.moduleVersion}`);
  }
  if (backup.schemaVersion) {
    console.log(`  Schema Version: ${backup.schemaVersion}`);
  }
  console.log(`  Status:         ${backup.status}`);
  console.log(`  Size:           ${formatSize(backup.sizeBytes)}`);
  console.log(
    `  Date:           ${new Date(backup.startedAt).toISOString().replace('T', ' ').substring(0, 19)} UTC`,
  );
  console.log(`  Storage:        ${storage?.storageId ?? 'unknown'} (${storage?.name ?? '?'})`);
  console.log(`  Path:           ${backup.storagePath}`);
  if (backup.errorMessage) {
    console.log(`  Error:          ${backup.errorMessage}`);
  }
  console.log('');

  return { success: true, message: `Backup detail: ${backupId}` };
}

/**
 * Say, per module, when its data was last actually captured.
 *
 * The listing above is a log of ATTEMPTS, and an attempt log is the one thing
 * that cannot answer the question an operator is really asking. On celilo-mgr
 * the forgejo rows read:
 *
 *   ✗ 17cedba4  forgejo      0 B        1h ago
 *   ✗ 99a9f819  forgejo      0 B        2h ago
 *   ✗ fbb4d355  forgejo      0 B        3h ago
 *
 * — a tidy hourly cadence, every row on time, and not one byte of backup
 * anywhere in it. Regular failure and regular success have the same silhouette
 * at a glance; the `✗` is one character wide and the rhythm is what the eye
 * reads. That listing was true for a day while production had no forgejo
 * backup at all (celilo#685).
 *
 * So the recovery question gets answered directly rather than left to be
 * inferred from a column of marks. `never` and a failure count are the two
 * facts a column of attempts structurally cannot show.
 *
 * System backups are skipped: they are not per-module and have no cadence.
 */
function printLastSuccessSummary(backupList: Backup[]): void {
  const moduleIds = backedUpModuleIds(backupList);
  if (moduleIds.length === 0) return;

  const lines = lastSuccessSummaryLines(
    moduleIds.map((moduleId) => ({ moduleId, ...loadBackupHistory(moduleId) })),
    Date.now(),
  );
  console.log('\nLast successful backup:');
  for (const line of lines) console.log(line);
}

/** The modules named by a listing, deduplicated. System rows have no module. */
export function backedUpModuleIds(backupList: Backup[]): string[] {
  const ids = backupList
    .filter((b) => b.backupType === 'module_data' && b.moduleId)
    .map((b) => b.moduleId as string);
  return [...new Set(ids)].sort();
}

/** One line per module: when it was last captured, and what has failed since. */
export function lastSuccessSummaryLines(
  entries: Array<{ moduleId: string; lastSuccessAt: Date | null; consecutiveFailures: number }>,
  now: number,
): string[] {
  return entries.map(({ moduleId, lastSuccessAt, consecutiveFailures }) => {
    const when = lastSuccessAt ? formatRelativeDate(lastSuccessAt, now) : 'never';
    const since =
      consecutiveFailures > 0
        ? `  (${consecutiveFailures} failed attempt${consecutiveFailures === 1 ? '' : 's'} since)`
        : '';
    return `  ${moduleId.padEnd(20)} ${when}${since}`;
  });
}

export async function handleBackupList(
  args: string[],
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    const moduleIdOrBackupId = args[0];
    const limit = typeof flags.limit === 'string' ? Number.parseInt(flags.limit, 10) : 20;

    // If the argument looks like a backup ID (hex chars), show detail view
    if (moduleIdOrBackupId && /^[0-9a-f]{8,}$/i.test(moduleIdOrBackupId)) {
      const backup = getBackup(moduleIdOrBackupId);
      if (backup) {
        celiloIntro('Backup Detail');
        return showBackupDetail(moduleIdOrBackupId);
      }
      // Fall through to module filter if not a backup ID
    }

    celiloIntro('Available Backups');

    const moduleId = moduleIdOrBackupId;
    const backupList = listBackups({ moduleId, limit });

    if (backupList.length === 0) {
      console.log('No backups found.\n');
      console.log('Create a backup:');
      console.log('  celilo module backup <module-id>');
      return { success: true, message: 'No backups found' };
    }

    console.log('');

    for (const backup of backupList) {
      const id = backup.id.substring(0, 8);
      const module = backup.backupType === 'system_state' ? '[system]' : (backup.moduleId ?? '?');
      const when = formatRelativeDate(new Date(backup.startedAt));
      const size = formatSize(backup.sizeBytes);
      const statusIcon =
        backup.status === 'completed' ? '✓' : backup.status === 'failed' ? '✗' : '…';

      const nameTag = backup.name ? `  "${backup.name}"` : '';
      console.log(
        `  ${statusIcon} ${id}  ${module.padEnd(12)} ${size.padEnd(10)} ${when}${nameTag}`,
      );
    }

    console.log(`\n${backupList.length} backup${backupList.length === 1 ? '' : 's'} shown.`);
    printLastSuccessSummary(backupList);
    console.log('Run "celilo backup list <id>" for details.\n');

    return { success: true, message: `Found ${backupList.length} backup(s)` };
  } catch (error) {
    return {
      success: false,
      error: `Failed to list backups: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
