/**
 * Capability Secret Access Helpers
 * Functions for checking if fields are secrets and retrieving secret values
 */

import type { Database } from 'bun:sqlite';
import type { PluginManifest } from '../manifest/schema';
import { decryptSecret } from '../secrets/encryption';
import { getOrCreateMasterKey } from '../secrets/master-key';
import { checkAllowlist, getProviderManifest } from './validation';

/**
 * Check if a capability field is marked as secret in the provider manifest
 *
 * Execution function (Rule 10.1) - performs database query
 *
 * @param capabilityName - Name of the capability (e.g., dns_external)
 * @param fieldPath - Path to the field (e.g., tsig or server.ip.primary)
 * @param db - Database connection
 * @returns True if field is a secret
 */
export function isCapabilityFieldSecret(
  capabilityName: string,
  fieldPath: string,
  db: Database,
): boolean {
  const providerManifest = getProviderManifest(capabilityName, db);

  if (!providerManifest) {
    return false;
  }

  const capabilityDef = providerManifest.provides?.capabilities?.find(
    (cap) => cap.name === capabilityName,
  );

  if (!capabilityDef?.secrets) {
    return false;
  }

  // Check if fieldPath matches any secret name
  return capabilityDef.secrets.some((secret) => secret.name === fieldPath);
}

/**
 * Check if consumer plugin can access a capability secret
 *
 * Execution function (Rule 10.1) - performs database queries
 *
 * @param consumerPluginId - Plugin ID requesting access
 * @param capabilityName - Name of the capability
 * @param secretName - Name of the secret
 * @param db - Database connection
 * @returns True if access is allowed
 */
export function checkCapabilitySecretAccess(
  consumerPluginId: string,
  capabilityName: string,
  secretName: string,
  db: Database,
): boolean {
  // Get provider manifest
  const providerManifest = getProviderManifest(capabilityName, db);

  if (!providerManifest) {
    return false;
  }

  // Get consumer manifest
  const consumerResult = db
    .prepare('SELECT manifest_data FROM plugins WHERE id = ?')
    .get(consumerPluginId) as { manifest_data: string } | undefined;

  if (!consumerResult) {
    return false;
  }

  let consumerManifest: PluginManifest;
  try {
    consumerManifest = JSON.parse(consumerResult.manifest_data) as PluginManifest;
  } catch (error) {
    throw new Error(
      `Failed to parse manifest for ${consumerPluginId}: ${error instanceof Error ? error.message : 'Invalid JSON'}`,
    );
  }

  // Get list of capabilities provided by consumer
  const consumerCapabilities = (consumerManifest.provides?.capabilities || []).map(
    (cap) => cap.name,
  );

  // Find secret definition in provider manifest
  const capabilityDef = providerManifest.provides?.capabilities?.find(
    (cap) => cap.name === capabilityName,
  );

  if (!capabilityDef?.secrets) {
    return false;
  }

  const secret = capabilityDef.secrets.find((s) => s.name === secretName);

  if (!secret) {
    return false;
  }

  // Check if secret has readable_by restriction
  if (!secret.readable_by || secret.readable_by.length === 0) {
    // No restriction - accessible to all
    return true;
  }

  // Check if consumer provides any capability in the allowlist
  return checkAllowlist(consumerCapabilities, secret.readable_by);
}

/**
 * Get and decrypt capability secret
 *
 * Execution function (Rule 10.1) - performs database query and decryption
 *
 * @param capabilityName - Name of the capability
 * @param secretName - Name of the secret
 * @param db - Database connection
 * @returns Decrypted secret value
 * @throws Error if secret not found or decryption fails
 */
export async function getCapabilitySecret(
  capabilityName: string,
  secretName: string,
  db: Database,
): Promise<string> {
  // Get capability ID
  const capabilityResult = db
    .prepare('SELECT id FROM capabilities WHERE capability_name = ? LIMIT 1')
    .get(capabilityName) as { id: number } | undefined;

  if (!capabilityResult) {
    throw new Error(`Capability '${capabilityName}' not found`);
  }

  // Get encrypted secret
  const secretResult = db
    .prepare(
      'SELECT encrypted_value, iv, auth_tag FROM capability_secrets WHERE capability_id = ? AND name = ?',
    )
    .get(capabilityResult.id, secretName) as
    | { encrypted_value: string; iv: string; auth_tag: string }
    | undefined;

  if (!secretResult) {
    throw new Error(`Secret '${secretName}' not found in capability '${capabilityName}'`);
  }

  // Decrypt secret
  const masterKey = await getOrCreateMasterKey();

  return decryptSecret(
    {
      encryptedValue: secretResult.encrypted_value,
      iv: secretResult.iv,
      authTag: secretResult.auth_tag,
    },
    masterKey,
  );
}
