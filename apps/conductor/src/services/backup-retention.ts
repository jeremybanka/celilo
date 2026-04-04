/**
 * Backup retention service.
 * Enforces retention policies defined in module manifests.
 * Policies are count-based (keep last N) and age-based (delete older than X days).
 * Whichever limit is hit first triggers deletion.
 */

import type { Backup } from '../db/schema';
import { deleteBackupRecord, listCompletedBackupsForModule } from './backup-metadata';
import { createStorageProvider } from './backup-storage';

export interface RetentionPolicy {
  count: number;
  maxAgeDays: number;
}

export interface PruneResult {
  moduleId: string;
  deleted: number;
  deletedPaths: string[];
}

/**
 * Identify backups that should be pruned per the retention policy
 */
export function identifyExpiredBackups(backupsList: Backup[], policy: RetentionPolicy): Backup[] {
  const now = Date.now();
  const maxAgeMs = policy.maxAgeDays * 24 * 60 * 60 * 1000;
  const expired: Backup[] = [];

  // Backups are already sorted newest-first from the query
  for (let i = 0; i < backupsList.length; i++) {
    const backup = backupsList[i];
    const age = now - new Date(backup.startedAt).getTime();
    const exceedsCount = i >= policy.count;
    const exceedsAge = age > maxAgeMs;

    if (exceedsCount || exceedsAge) {
      expired.push(backup);
    }
  }

  return expired;
}

/**
 * Prune expired backups for a module.
 * Deletes from storage and removes database records.
 */
export async function pruneBackupsForModule(
  moduleId: string,
  policy: RetentionPolicy,
  dryRun = false,
): Promise<PruneResult> {
  const backupsList = listCompletedBackupsForModule(moduleId);
  const expired = identifyExpiredBackups(backupsList, policy);

  if (dryRun || expired.length === 0) {
    return {
      moduleId,
      deleted: expired.length,
      deletedPaths: expired.map((b) => b.storagePath),
    };
  }

  const deletedPaths: string[] = [];

  for (const backup of expired) {
    try {
      const provider = await createStorageProvider(backup.storageId);
      await provider.delete(backup.storagePath);
    } catch {
      // Storage deletion may fail if file already removed — continue
    }
    deleteBackupRecord(backup.id);
    deletedPaths.push(backup.storagePath);
  }

  return {
    moduleId,
    deleted: deletedPaths.length,
    deletedPaths,
  };
}
