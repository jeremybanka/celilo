/**
 * Capability Secret Validation
 * Validates and prompts for missing capability secrets during plugin generation
 */

import type { Database } from 'bun:sqlite';
import { capabilitySecrets, capabilities } from '../db/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { getOrCreateMasterKey } from '../secrets/master-key';
import { encryptSecret } from '../secrets/encryption';
import { conductorIntro, promptPassword } from '../cli/prompts';

export interface MissingCapabilitySecret {
  capabilityId: number;
  capabilityName: string;
  secretName: string;
  description: string | null;
}

export interface SecretValidationResult {
  success: boolean;
  error?: string;
  missingSecrets?: MissingCapabilitySecret[];
}

/**
 * Check if plugin has any missing capability secrets
 *
 * Policy function (Rule 10.1) - reads database, no side effects
 *
 * @param pluginId - Plugin identifier
 * @param db - Database connection
 * @returns Validation result with list of missing secrets
 */
export async function validateCapabilitySecrets(
  pluginId: string,
  db: Database,
): Promise<SecretValidationResult> {
  // Get all capabilities provided by this plugin
  const pluginCapabilities = db
    .prepare(
      `SELECT id, capability_name FROM capabilities WHERE plugin_id = ?`,
    )
    .all(pluginId) as Array<{ id: number; capability_name: string }>;

  if (pluginCapabilities.length === 0) {
    return { success: true }; // No capabilities = no secrets needed
  }

  // Check for secrets with NULL encrypted_value
  const missingSecrets: MissingCapabilitySecret[] = [];

  for (const capability of pluginCapabilities) {
    const secrets = db
      .prepare(
        `SELECT name, description
         FROM capability_secrets
         WHERE capability_id = ? AND encrypted_value IS NULL`,
      )
      .all(capability.id) as Array<{ name: string; description: string | null }>;

    for (const secret of secrets) {
      missingSecrets.push({
        capabilityId: capability.id,
        capabilityName: capability.capability_name,
        secretName: secret.name,
        description: secret.description,
      });
    }
  }

  if (missingSecrets.length === 0) {
    return { success: true };
  }

  // Build error message
  const secretList = missingSecrets
    .map((s) => `  • ${s.capabilityName}.${s.secretName}`)
    .join('\n');

  return {
    success: false,
    error: `Missing required capability secrets:\n${secretList}\n\nRun generation in interactive mode to provide values.`,
    missingSecrets,
  };
}

/**
 * Prompt user for missing capability secrets
 *
 * Execution function (Rule 10.1) - performs I/O (prompts, database writes)
 *
 * @param pluginId - Plugin identifier
 * @param missingSecrets - List of missing secrets to prompt for
 * @param db - Database connection
 * @returns Success/failure result
 */
export async function promptForMissingCapabilitySecrets(
  pluginId: string,
  missingSecrets: MissingCapabilitySecret[],
  db: Database,
): Promise<{ success: boolean; error?: string }> {
  await conductorIntro(`🔐 Capability secrets needed for ${pluginId}`);

  console.log('\nThe following capability secrets are required:\n');

  const masterKey = await getOrCreateMasterKey();

  for (const secret of missingSecrets) {
    try {
      const description = secret.description || 'No description provided';
      console.log(`\n${secret.capabilityName}.${secret.secretName}`);
      console.log(`  ${description}\n`);

      const value = await promptPassword({
        message: secret.secretName,
        placeholder: 'Press Enter to auto-generate',
        validate: (val) => {
          // Allow empty input - will auto-generate
          return undefined;
        },
      });

      // Auto-generate if user pressed Enter
      let finalValue = value;
      if (!value || value.trim() === '') {
        const { randomBytes } = await import('node:crypto');
        const randomValue = randomBytes(32);
        finalValue = randomValue.toString('base64');
        console.log(`  🔑 Auto-generated base64-encoded secret`);
      }

      // Encrypt and store the secret value
      const encrypted = encryptSecret(finalValue, masterKey);

      db.prepare(
        `UPDATE capability_secrets
         SET encrypted_value = ?, iv = ?, auth_tag = ?, updated_at = unixepoch()
         WHERE capability_id = ? AND name = ?`,
      ).run(
        encrypted.encryptedValue,
        encrypted.iv,
        encrypted.authTag,
        secret.capabilityId,
        secret.secretName,
      );

      console.log(`  ✓ Saved ${secret.secretName}`);
    } catch (error) {
      console.error(`\n✗ Failed to save ${secret.secretName}: ${error instanceof Error ? error.message : String(error)}`);
      return {
        success: false,
        error: `Failed to collect capability secret: ${secret.secretName}`,
      };
    }
  }

  console.log('\n✅ All capability secrets saved successfully!\n');
  return { success: true };
}
