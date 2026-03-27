/**
 * Capability Registration
 * Handles registration of capabilities during plugin import
 */

import type { Database } from 'bun:sqlite';
import { randomBytes } from 'node:crypto';
import type { PluginManifest } from '../manifest/schema';
import { encryptSecret } from '../secrets/encryption';
import type { EncryptedSecret } from '../secrets/encryption';
import { getOrCreateMasterKey } from '../secrets/master-key';

export interface RegistrationResult {
  success: boolean;
  error?: string;
  details?: unknown;
}

export interface CapabilitySecretDefinition {
  name: string;
  type: 'string' | 'number' | 'boolean';
  description?: string;
  readable_by?: string[];
}

/**
 * Register all capabilities provided by a plugin
 *
 * Execution function (Rule 10.1) - performs database operations
 *
 * @param pluginId - Plugin identifier
 * @param manifest - Plugin manifest
 * @param db - Database connection
 * @param flags - CLI flags (e.g., auto-generate-secrets)
 * @returns Registration result
 */
export async function registerPluginCapabilities(
  pluginId: string,
  manifest: PluginManifest,
  db: Database,
  _flags: Record<string, unknown> = {},
): Promise<RegistrationResult> {
  if (!manifest.provides?.capabilities || manifest.provides.capabilities.length === 0) {
    return { success: true }; // No capabilities to register
  }

  try {
    const _masterKey = await getOrCreateMasterKey();

    for (const capability of manifest.provides.capabilities) {
      // Build capability data by resolving $self: variables
      const capabilityData = buildCapabilityData(capability, manifest);

      // Insert capability into database (with optional zones)
      const zones = capability.zones ? JSON.stringify(capability.zones) : null;
      const capabilityRecord = db
        .prepare(
          `INSERT INTO capabilities (plugin_id, capability_name, version, data, zones, registered_at)
           VALUES (?, ?, ?, ?, ?, unixepoch())
           RETURNING id`,
        )
        .get(
          pluginId,
          capability.name,
          capability.version,
          JSON.stringify(capabilityData),
          zones,
        ) as {
        id: number;
      };

      // Register capability secret metadata (values will be prompted during generation)
      if (capability.secrets && capability.secrets.length > 0) {
        for (const secret of capability.secrets) {
          // Store secret metadata only (no value yet)
          db.prepare(
            `INSERT INTO capability_secrets (capability_id, name, description, created_at, updated_at)
             VALUES (?, ?, ?, unixepoch(), unixepoch())`,
          ).run(capabilityRecord.id, secret.name, secret.description || null);
        }
      }
    }

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: 'Failed to register capabilities',
      details: error,
    };
  }
}

/**
 * Build capability data by resolving $self: variables
 *
 * Policy function (Rule 10.1) - pure data transformation
 *
 * Note: Only resolves $self: variables. Other variable types ($system:, $capability:)
 * are resolved during generation, not registration.
 *
 * @param capability - Capability definition from manifest
 * @param manifest - Plugin manifest (for $self: variable resolution)
 * @returns Capability data with resolved variables
 */
export function buildCapabilityData(
  capability: { data?: Record<string, unknown> },
  _manifest: PluginManifest,
): Record<string, unknown> {
  if (!capability.data) {
    return {};
  }

  // Capability data is static (no $self: variables in well-known capabilities)
  // This function is here for future extensibility
  return structuredClone(capability.data);
}

/**
 * Prompt user for secret value or auto-generate
 *
 * Execution function (Rule 10.1) - performs I/O (console input)
 *
 * @param secretName - Name of the secret
 * @param description - Description of the secret
 * @param autoGenerate - Whether to auto-generate without prompting
 * @returns Secret value
 */
export async function promptForSecretValue(
  secretName: string,
  description: string,
  autoGenerate: boolean,
): Promise<string> {
  if (autoGenerate) {
    // Auto-generate secret (TSIG keys are base64-encoded 32-byte values)
    const randomValue = randomBytes(32);
    return randomValue.toString('base64');
  }

  // Check if stdin is available (TTY check)
  if (!process.stdin.isTTY) {
    throw new Error(
      `Cannot prompt for secret '${secretName}': stdin is not available.\nUse --auto-generate-secrets flag to auto-generate capability secrets.`,
    );
  }

  // Prompt user for secret value
  console.log('\nCapability secret required:');
  console.log(`  • ${secretName}: ${description}`);
  console.log(`\nEnter value for ${secretName} (or press Enter to auto-generate):`);

  // Read from stdin
  const readline = await import('node:readline');
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question('> ', (answer) => {
      rl.close();

      if (answer.trim() === '') {
        // User pressed Enter - auto-generate
        const randomValue = randomBytes(32);
        const generated = randomValue.toString('base64');
        console.log('  ✓ Auto-generated secret (hmac-sha256)');
        resolve(generated);
      } else {
        resolve(answer.trim());
      }
    });
  });
}

/**
 * Encrypt and store capability secret
 *
 * Execution function (Rule 10.1) - performs database operations
 *
 * @param capabilityId - Capability ID from database
 * @param name - Secret name
 * @param value - Plaintext secret value
 * @param masterKey - Master encryption key
 * @param db - Database connection
 */
export async function storeCapabilitySecret(
  capabilityId: number,
  name: string,
  value: string,
  masterKey: Buffer,
  db: Database,
): Promise<void> {
  const encrypted: EncryptedSecret = encryptSecret(value, masterKey);

  db.prepare(
    `INSERT INTO capability_secrets (capability_id, name, encrypted_value, iv, auth_tag, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, unixepoch(), unixepoch())`,
  ).run(capabilityId, name, encrypted.encryptedValue, encrypted.iv, encrypted.authTag);
}
