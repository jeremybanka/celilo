/**
 * Backup Restore Command
 * Restores from a backup archive, executing the module's on_restore hook.
 */

import * as p from '@clack/prompts';
import { formatSize, getBackup } from '../../services/backup-metadata';
import { restoreModuleBackup, restoreSystemStateBackup } from '../../services/backup-restore';
import { getBackupStorage } from '../../services/backup-storage';
import { conductorIntro, conductorOutro } from '../prompts';
import type { CommandResult } from '../types';

export async function handleBackupRestore(
  args: string[],
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    conductorIntro('Restore Backup');

    const backupId = args[0];
    if (!backupId) {
      return {
        success: false,
        error: 'Backup ID is required\n\nUsage: conductor backup restore <backup-id>',
      };
    }

    const backup = getBackup(backupId);
    if (!backup) {
      return { success: false, error: `Backup not found: ${backupId}` };
    }

    if (backup.status !== 'completed') {
      return {
        success: false,
        error: `Cannot restore backup with status '${backup.status}'. Only completed backups can be restored.`,
      };
    }

    // Show backup details
    const storage = getBackupStorage(backup.storageId);
    const isSystem = backup.backupType === 'system_state';

    console.log('\nBackup Details:');
    console.log(`  Type:           ${isSystem ? 'System State' : 'Module Data'}`);
    if (!isSystem) {
      console.log(`  Module:         ${backup.moduleId ?? 'unknown'}`);
      if (backup.moduleVersion) {
        console.log(`  Module Version: ${backup.moduleVersion}`);
      }
      if (backup.schemaVersion) {
        console.log(`  Schema Version: ${backup.schemaVersion}`);
      }
    }
    console.log(
      `  Date:           ${new Date(backup.startedAt).toISOString().replace('T', ' ').substring(0, 19)} UTC`,
    );
    console.log(`  Size:           ${formatSize(backup.sizeBytes)}`);
    console.log(`  Storage:        ${storage?.storageId ?? 'unknown'}`);
    console.log('');

    if (isSystem) {
      console.log('⚠ This will replace the current Conductor database with the backup version.');
      console.log('  All module configs, secrets, and state will be overwritten.\n');
    }

    // Confirm unless --yes
    if (!flags.yes) {
      const confirmed = await p.confirm({
        message: 'Proceed with restore?',
        initialValue: false,
      });

      if (p.isCancel(confirmed) || !confirmed) {
        p.cancel('Restore cancelled');
        return { success: false, error: 'Cancelled by user' };
      }
    }

    if (isSystem) {
      // System state restore
      console.log('\n▸ Downloading and decrypting backup...');
      const result = await restoreSystemStateBackup(backup);

      if (!result.success) {
        console.log(`✗ ${result.error}`);
        return { success: false, error: result.error ?? 'Restore failed' };
      }

      console.log('✓ System state restored');
      conductorOutro('Restore complete. The database has been replaced with the backup version.');
    } else {
      // Module data restore
      console.log('\n▸ Downloading and decrypting backup...');
      console.log('▸ Executing on_restore hook...');

      const result = await restoreModuleBackup(backup, { runHealthCheck: true });

      if (!result.success) {
        console.log(`✗ ${result.error}`);
        return { success: false, error: result.error ?? 'Restore failed' };
      }

      console.log('✓ on_restore completed');

      if (result.healthCheckPassed === true) {
        console.log('✓ Health check passed');
      } else if (result.healthCheckPassed === false) {
        console.log('⚠ Health check failed after restore');
      }

      conductorOutro('Restore complete.');
    }

    return { success: true, message: `Restored backup: ${backupId}` };
  } catch (error) {
    return {
      success: false,
      error: `Restore failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
