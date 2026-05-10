/**
 * Storage Add Local Command
 * Configure a local filesystem backup storage destination
 */

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { getDataDir } from '../../config/paths';
import {
  addBackupStorage,
  setDefaultBackupStorage,
  verifyBackupStorage,
} from '../../services/backup-storage';
import { celiloIntro, celiloOutro, promptConfirm, promptText } from '../prompts';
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
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    celiloIntro('Add Local Backup Storage');

    // Support non-interactive mode via flags
    const flagName = typeof flags.name === 'string' ? flags.name : undefined;
    const flagPath = typeof flags.path === 'string' ? flags.path : undefined;

    const name =
      flagName ??
      (await promptText({
        message: 'Human-readable name:',
        defaultValue: 'Local Backups',
        placeholder: 'Local Backups',
        validate: validateRequired('Storage name'),
      }));

    // Default path lives under celilo's own data dir
    // (~/.local/share/celilo/backups on Linux, ~/Library/Application
    // Support/celilo/backups on macOS). The directory is owned by the
    // running user, mkdir -p succeeds without sudo, and operators who
    // want NAS / external paths can override at the prompt. This
    // replaces the prior placeholder of "/var/backups/celilo" which
    // looked authoritative but required root to write.
    const defaultPath = join(getDataDir(), 'backups');

    const path =
      flagPath ??
      (await promptText({
        message: 'Storage directory path:',
        defaultValue: defaultPath,
        placeholder: defaultPath,
        validate: validateRequired('Storage path'),
      }));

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
      celiloOutro(
        `Storage '${storage.storageId}' added but not verified.\n\nFix the path and re-verify: celilo storage verify ${storage.storageId}`,
      );
      return { success: true, message: `Added storage: ${storage.storageId} (not verified)` };
    }

    console.log(`✓ ${result.message}`);

    if (flagName && flagPath) {
      // Non-interactive: auto-set as default
      setDefaultBackupStorage(storage.id);
      console.log('✓ Set as default');
    } else {
      const makeDefault = await promptConfirm({
        message: 'Set as default backup destination?',
        initialValue: true,
      });

      if (makeDefault) {
        setDefaultBackupStorage(storage.id);
        console.log('✓ Set as default');
      }
    }

    celiloOutro(
      `Storage '${storage.storageId}' (${name}) added and verified!\n\nStorage ID: ${storage.storageId}\nPath: ${resolvedPath}\n\nNext steps:\n  celilo backup create              Create a backup\n  celilo storage list               List storage destinations`,
    );

    return { success: true, message: `Added local storage: ${storage.storageId}` };
  } catch (error) {
    return {
      success: false,
      error: `Failed to add local storage: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
