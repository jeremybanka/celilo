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
import { celiloIntro, celiloOutro, promptConfirm, promptPassword, promptText } from '../prompts';
import type { CommandResult } from '../types';
import { validateRequired } from '../validators';

export async function handleStorageAddS3(
  _args: string[],
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    celiloIntro('Add S3 Backup Storage');

    // Support non-interactive mode via flags (scriptable from docker-exec /
    // automation). region + endpoint have sensible defaults; name, bucket, and
    // the two credential flags are required for a fully non-interactive run.
    const flagName = typeof flags.name === 'string' ? flags.name : undefined;
    const flagBucket = typeof flags.bucket === 'string' ? flags.bucket : undefined;
    const flagRegion = typeof flags.region === 'string' ? flags.region : undefined;
    const flagEndpoint = typeof flags.endpoint === 'string' ? flags.endpoint : undefined;
    const flagAccessKeyId =
      typeof flags['access-key-id'] === 'string' ? flags['access-key-id'] : undefined;
    const flagSecretAccessKey =
      typeof flags['secret-access-key'] === 'string' ? flags['secret-access-key'] : undefined;

    const nonInteractive = Boolean(
      flagName && flagBucket && flagAccessKeyId && flagSecretAccessKey,
    );

    const name =
      flagName ??
      (await promptText({
        message: 'Human-readable name:',
        placeholder: 'e.g., Backblaze B2 Backups',
        validate: validateRequired('Storage name'),
      }));

    const bucket =
      flagBucket ??
      (await promptText({
        message: 'Bucket name:',
        placeholder: 'e.g., homelab-backups',
        validate: validateRequired('Bucket name'),
      }));

    const region =
      flagRegion ??
      (await promptText({
        message: 'Region:',
        defaultValue: 'us-east-1',
        placeholder: 'us-east-1',
        validate: validateRequired('Region'),
      }));

    const endpoint =
      flagEndpoint ??
      (await promptText({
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
      }));

    if (
      flagEndpoint &&
      !flagEndpoint.startsWith('https://') &&
      !flagEndpoint.startsWith('http://')
    ) {
      return {
        success: false,
        error: `Invalid --endpoint '${flagEndpoint}': must start with https:// or http://`,
      };
    }

    const accessKeyId =
      flagAccessKeyId ??
      (await promptText({
        message: 'Access Key ID:',
        validate: validateRequired('Access Key ID'),
      }));

    const secretAccessKey =
      flagSecretAccessKey ??
      (await promptPassword({
        message: 'Secret Access Key:',
        validate: validateRequired('Secret Access Key'),
      }));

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
      celiloOutro(
        `Storage '${storage.storageId}' added but not verified.\n\nCheck credentials and re-verify: celilo storage verify ${storage.storageId}`,
      );
      return { success: true, message: `Added storage: ${storage.storageId} (not verified)` };
    }

    console.log(`✓ ${result.message}`);

    if (nonInteractive) {
      // Non-interactive: auto-set as default (matches storage-add-local).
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
      `Storage '${storage.storageId}' (${name}) added and verified!\n\nStorage ID: ${storage.storageId}\nBucket: ${bucket}\nEndpoint: ${endpoint}\n\nNext steps:\n  celilo module backup <module-id>  Create a backup\n  celilo storage list               List storage destinations`,
    );

    return { success: true, message: `Added S3 storage: ${storage.storageId}` };
  } catch (error) {
    return {
      success: false,
      error: `Failed to add S3 storage: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
