/**
 * Storage Set Default Command
 * Set the default backup storage destination
 */

import {
  getBackupStorageByStorageId,
  setDefaultBackupStorage,
} from '../../services/backup-storage';
import { conductorIntro, conductorOutro } from '../prompts';
import type { CommandResult } from '../types';

export async function handleStorageSetDefault(
  args: string[],
  _flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    conductorIntro('Set Default Backup Storage');

    const storageId = args[0];
    if (!storageId) {
      return {
        success: false,
        error: 'Storage ID is required\n\nUsage: conductor storage set-default <storage-id>',
      };
    }

    const storage = getBackupStorageByStorageId(storageId);
    if (!storage) {
      return { success: false, error: `Storage not found: ${storageId}` };
    }

    setDefaultBackupStorage(storage.id);

    conductorOutro(
      `'${storage.storageId}' (${storage.name}) is now the default backup destination.`,
    );

    return { success: true, message: `Set default storage: ${storage.storageId}` };
  } catch (error) {
    return {
      success: false,
      error: `Failed to set default: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
