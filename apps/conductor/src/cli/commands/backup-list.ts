/**
 * Backup List Command
 * Lists available backups with metadata.
 */

import { formatSize, listBackups } from '../../services/backup-metadata';
import { getBackupStorage } from '../../services/backup-storage';
import { conductorIntro } from '../prompts';
import type { CommandResult } from '../types';

export async function handleBackupList(
  args: string[],
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    conductorIntro('Available Backups');

    const moduleId = args[0];
    const limit = typeof flags.limit === 'string' ? Number.parseInt(flags.limit, 10) : 20;

    const backupList = listBackups({ moduleId, limit });

    if (backupList.length === 0) {
      console.log('No backups found.\n');
      console.log('Create a backup:');
      console.log('  conductor backup create');
      return { success: true, message: 'No backups found' };
    }

    // Table header
    console.log('');
    console.log(
      `${'ID'.padEnd(10)} ${'Module'.padEnd(14)} ${'Version'.padEnd(10)} ${'Date'.padEnd(22)} ${'Size'.padEnd(10)} ${'Status'.padEnd(10)}`,
    );
    console.log(
      `${'─'.repeat(10)} ${'─'.repeat(14)} ${'─'.repeat(10)} ${'─'.repeat(22)} ${'─'.repeat(10)} ${'─'.repeat(10)}`,
    );

    for (const backup of backupList) {
      const id = backup.id.substring(0, 8);
      const module =
        backup.backupType === 'system_state' ? '[system]' : (backup.moduleId ?? 'unknown');
      const version =
        backup.moduleVersion ?? (backup.schemaVersion ? `s:${backup.schemaVersion}` : '—');
      const date = backup.startedAt
        ? new Date(backup.startedAt).toISOString().replace('T', ' ').substring(0, 19)
        : '—';
      const size = formatSize(backup.sizeBytes);
      const statusIcon =
        backup.status === 'completed' ? '✓' : backup.status === 'failed' ? '✗' : '…';
      const status = `${statusIcon} ${backup.status}`;

      // Look up storage name
      const storage = getBackupStorage(backup.storageId);
      const storageName = storage?.storageId ?? '?';

      console.log(
        `${id.padEnd(10)} ${module.padEnd(14)} ${version.padEnd(10)} ${date.padEnd(22)} ${size.padEnd(10)} ${status}`,
      );

      // Show storage on second line if relevant
      if (backupList.length <= 10) {
        console.log(`${''.padEnd(10)} → ${storageName}: ${backup.storagePath}`);
      }
    }

    console.log(`\n${backupList.length} backup${backupList.length === 1 ? '' : 's'} shown.\n`);

    return {
      success: true,
      message: `Found ${backupList.length} backup(s)`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to list backups: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
