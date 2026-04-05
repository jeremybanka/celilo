/**
 * Storage Add Local Command
 * Configure a local filesystem backup storage destination
 */

import { homedir } from 'node:os';
import { resolve } from 'node:path';
import {
  addBackupStorage,
  setDefaultBackupStorage,
  verifyBackupStorage,
} from '../../services/backup-storage';
import { conductorIntro, conductorOutro, promptConfirm, promptText } from '../prompts';
import type { CommandResult } from '../types';
import { validateRequired } from '../validators';

/**
 * Expand leading tilde to the user's home directory.
 * Node.js fs functions don't expand ~ like the shell does.
 */
function expandTilde(path: string): string {
  if (path.startsWith('~/') || path === '~') {
    return path.replace('~', homedir());
  }
  return path;
}

export async function handleStorageAddLocal(
  _args: string[],
  _flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    conductorIntro('Add Local Backup Storage');

    const name = await promptText({
      message: 'Human-readable name:',
      defaultValue: 'Local Backups',
      placeholder: 'Local Backups',
      validate: validateRequired('Storage name'),
    });

    const path = await promptText({
      message: 'Storage directory path:',
      placeholder: 'e.g., /mnt/nas/backups or /var/backups/conductor',
      validate: validateRequired('Storage path'),
    });

    const resolvedPath = resolve(expandTilde(path));

    const storage = await addBackupStorage({
      name,
      providerName: 'local',
      credentials: { path: resolvedPath },
    });

    console.log(`\nStorage '${storage.storageId}' saved`);
    console.log('Testing storage access...');

    const { result } = await verifyBackupStorage(storage.id);

    if (!result.success) {
      console.log(`\n✗ Verification failed: ${result.message}`);
      conductorOutro(
        `Storage '${storage.storageId}' added but not verified.\n\nFix the path and re-verify: conductor storage verify ${storage.storageId}`,
      );
      return { success: true, message: `Added storage: ${storage.storageId} (not verified)` };
    }

    console.log(`✓ ${result.message}`);

    const makeDefault = await promptConfirm({
      message: 'Set as default backup destination?',
      initialValue: true,
    });

    if (makeDefault) {
      setDefaultBackupStorage(storage.id);
      console.log('✓ Set as default');
    }

    conductorOutro(
      `Storage '${storage.storageId}' (${name}) added and verified!\n\nStorage ID: ${storage.storageId}\nPath: ${resolvedPath}\n\nNext steps:\n  conductor backup create              Create a backup\n  conductor storage list               List storage destinations`,
    );

    return { success: true, message: `Added local storage: ${storage.storageId}` };
  } catch (error) {
    return {
      success: false,
      error: `Failed to add local storage: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
