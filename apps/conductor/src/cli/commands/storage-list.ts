/**
 * Storage List Command
 * List all configured backup storage destinations
 */

import { listBackupStorages } from '../../services/backup-storage';
import { conductorIntro } from '../prompts';
import type { CommandResult } from '../types';

export async function handleStorageList(
  _args: string[],
  _flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    conductorIntro('Backup Storage Destinations');

    const storages = listBackupStorages();

    if (storages.length === 0) {
      console.log('No backup storage destinations configured.\n');
      console.log('Add storage:');
      console.log('  conductor storage add local');
      console.log('  conductor storage add s3');
      return { success: true, message: 'No storage destinations found' };
    }

    console.log('');
    for (const storage of storages) {
      const statusIcon = storage.verified ? '✓' : '✗';
      const statusText = storage.verified ? 'Verified' : 'Not Verified';
      const defaultTag = storage.isDefault ? ' (default)' : '';

      console.log(`${statusIcon} ${storage.storageId}${defaultTag} (${storage.name})`);
      console.log(`  Provider: ${storage.providerName}`);
      console.log(`  Status:   ${statusText}`);
      if (storage.verifiedAt) {
        console.log(`  Verified: ${storage.verifiedAt.toISOString()}`);
      }
      if (storage.verificationError) {
        console.log(`  Error:    ${storage.verificationError}`);
      }
      console.log(`  Created:  ${storage.createdAt.toISOString()}`);
      console.log('');
    }

    console.log(
      `Total: ${storages.length} storage destination${storages.length === 1 ? '' : 's'}\n`,
    );

    return { success: true, message: `Found ${storages.length} storage destination(s)` };
  } catch (error) {
    return {
      success: false,
      error: `Failed to list storage: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
