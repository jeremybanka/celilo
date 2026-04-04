/**
 * Storage Add S3 Command
 * Configure an S3-compatible backup storage destination.
 * Works with AWS S3, MinIO, Backblaze B2, Wasabi, and GCS (via S3 interface).
 */

import {
  addBackupStorage,
  setDefaultBackupStorage,
  verifyBackupStorage,
} from '../../services/backup-storage';
import {
  conductorIntro,
  conductorOutro,
  promptConfirm,
  promptPassword,
  promptText,
} from '../prompts';
import type { CommandResult } from '../types';
import { validateRequired } from '../validators';

export async function handleStorageAddS3(
  _args: string[],
  _flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    conductorIntro('Add S3 Backup Storage');

    const name = await promptText({
      message: 'Human-readable name:',
      placeholder: 'e.g., Backblaze B2 Backups',
      validate: validateRequired('Storage name'),
    });

    const bucket = await promptText({
      message: 'Bucket name:',
      placeholder: 'e.g., homelab-backups',
      validate: validateRequired('Bucket name'),
    });

    const region = await promptText({
      message: 'Region:',
      defaultValue: 'us-east-1',
      placeholder: 'us-east-1',
      validate: validateRequired('Region'),
    });

    const endpoint = await promptText({
      message: 'Endpoint URL:',
      defaultValue: 'https://s3.amazonaws.com',
      placeholder: 'https://s3.amazonaws.com',
      validate: (value) => {
        const err = validateRequired('Endpoint URL')(value);
        if (err) return err;
        if (value && !value.startsWith('https://') && !value.startsWith('http://')) {
          return 'Endpoint must start with https:// or http://';
        }
        return undefined;
      },
    });

    const accessKeyId = await promptText({
      message: 'Access Key ID:',
      validate: validateRequired('Access Key ID'),
    });

    const secretAccessKey = await promptPassword({
      message: 'Secret Access Key:',
      validate: validateRequired('Secret Access Key'),
    });

    const storage = await addBackupStorage({
      name,
      providerName: 's3',
      credentials: {
        bucket,
        region,
        endpoint,
        accessKeyId,
        secretAccessKey,
      },
    });

    console.log(`\nStorage '${storage.storageId}' saved`);
    console.log('Testing connection...');

    const { result } = await verifyBackupStorage(storage.id);

    if (!result.success) {
      console.log(`\n✗ Verification failed: ${result.message}`);
      conductorOutro(
        `Storage '${storage.storageId}' added but not verified.\n\nCheck credentials and re-verify: conductor storage verify ${storage.storageId}`,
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
      `Storage '${storage.storageId}' (${name}) added and verified!\n\nStorage ID: ${storage.storageId}\nBucket: ${bucket}\nEndpoint: ${endpoint}\n\nNext steps:\n  conductor backup create              Create a backup\n  conductor storage list               List storage destinations`,
    );

    return { success: true, message: `Added S3 storage: ${storage.storageId}` };
  } catch (error) {
    return {
      success: false,
      error: `Failed to add S3 storage: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
