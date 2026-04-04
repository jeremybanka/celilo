/**
 * Backup Create Command
 * Creates backups of system state and/or module data.
 */

import {
  createModuleBackup,
  createSystemStateBackup,
  findBackupEligibleModules,
  isBackupDue,
} from '../../services/backup-create';
import { formatSize } from '../../services/backup-metadata';
import { pruneBackupsForModule } from '../../services/backup-retention';
import { conductorIntro, conductorOutro } from '../prompts';
import type { CommandResult } from '../types';

export async function handleBackupCreate(
  args: string[],
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    conductorIntro('Create Backup');

    const specificModule = args[0];
    const force = Boolean(flags.force);
    const storageId = typeof flags.storage === 'string' ? flags.storage : undefined;

    let moduleBackupCount = 0;
    let moduleSkipCount = 0;
    let moduleNoHookCount = 0;

    if (specificModule) {
      // Back up a specific module
      console.log(`\n▸ Backing up ${specificModule}...`);
      const result = await createModuleBackup(specificModule, { storageId, force });
      if (!result.success) {
        console.log(`✗ ${specificModule} backup failed: ${result.error}`);
        return { success: false, error: `Backup failed: ${result.error}` };
      }
      console.log(`✓ ${specificModule} backed up (${formatSize(result.sizeBytes ?? 0)})`);
      console.log(`  → ${result.storagePath}`);
      moduleBackupCount = 1;
    } else {
      // Back up system state + all due modules
      console.log('\n▸ Backing up system state...');
      const sysResult = await createSystemStateBackup({ storageId });
      if (!sysResult.success) {
        console.log(`✗ System state backup failed: ${sysResult.error}`);
        return { success: false, error: `Backup failed: ${sysResult.error}` };
      }
      console.log(`✓ System state backed up (${formatSize(sysResult.sizeBytes ?? 0)})`);

      // Find and back up eligible modules
      const eligible = findBackupEligibleModules();

      if (eligible.length > 0) {
        console.log('\nChecking module backup schedules...');

        for (const { module: mod, manifest } of eligible) {
          const schedule = manifest.backup?.schedule ?? 'manual';
          const due = force || isBackupDue(mod.id, schedule);

          if (!due) {
            console.log(`  ${mod.id}: skipping (not due, schedule: ${schedule})`);
            moduleSkipCount++;
            continue;
          }

          console.log(`\n▸ Backing up ${mod.id}...`);
          const result = await createModuleBackup(mod.id, { storageId });
          if (!result.success) {
            console.log(`✗ ${mod.id} backup failed: ${result.error}`);
            continue;
          }
          console.log(`✓ ${mod.id} backed up (${formatSize(result.sizeBytes ?? 0)})`);
          console.log(`  → ${result.storagePath}`);
          moduleBackupCount++;

          // Auto-prune per retention policy
          const retention = manifest.backup?.retention;
          if (retention) {
            const pruneResult = await pruneBackupsForModule(mod.id, {
              count: retention.count,
              maxAgeDays: retention.max_age_days,
            });
            if (pruneResult.deleted > 0) {
              console.log(`  ✓ Pruned ${pruneResult.deleted} old backup(s)`);
            }
          }
        }
      }

      // Count modules without backup hooks for the summary
      const db = (await import('../../db/client')).getDb();
      const { modules: modulesTable } = await import('../../db/schema');
      const allInstalled = db
        .select()
        .from(modulesTable)
        .all()
        .filter((m) => m.state === 'INSTALLED' || m.state === 'VERIFIED');
      moduleNoHookCount = allInstalled.length - eligible.length;
    }

    // Summary
    const parts: string[] = [];
    if (moduleBackupCount > 0)
      parts.push(`${moduleBackupCount} module${moduleBackupCount === 1 ? '' : 's'} backed up`);
    if (moduleSkipCount > 0) parts.push(`${moduleSkipCount} skipped`);
    if (moduleNoHookCount > 0) parts.push(`${moduleNoHookCount} no hook`);

    const summary = parts.length > 0 ? `\nBackup complete: ${parts.join(', ')}.` : '';

    conductorOutro(`Backup complete.${summary}`);

    return { success: true, message: 'Backup complete' };
  } catch (error) {
    return {
      success: false,
      error: `Backup failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
