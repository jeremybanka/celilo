/**
 * Capability Access Validation
 * Validates that consumer plugins have permission to access capability secrets
 */

import type { Database } from 'bun:sqlite';
import type { PluginManifest } from '../manifest/schema';

export interface ValidationResult {
  success: boolean;
  error?: string;
  details?: unknown;
}

/**
 * Validate that consumer plugin can access required capability secrets
 *
 * Execution function (Rule 10.1) - performs database queries
 *
 * @param manifest - Consumer plugin manifest
 * @param db - Database connection
 * @returns Validation result
 */
export async function validateCapabilityAccess(
  manifest: PluginManifest,
  db: Database,
): Promise<ValidationResult> {
  // If plugin doesn't require capabilities, validation passes
  if (!manifest.requires?.capabilities || manifest.requires.capabilities.length === 0) {
    return { success: true };
  }

  // Get list of capabilities this plugin provides
  const consumerCapabilities = (manifest.provides?.capabilities || []).map((cap) => cap.name);

  // Check each required capability
  for (const requiredCapability of manifest.requires.capabilities) {
    // Get the provider plugin's manifest
    const providerManifest = getProviderManifest(requiredCapability.name, db);

    if (!providerManifest) {
      return {
        success: false,
        error: `Required capability '${requiredCapability.name}' not found. No plugin provides this capability.`,
      };
    }

    // Check if any secrets in the capability require access permissions
    const capabilityDef = providerManifest.provides?.capabilities?.find(
      (cap) => cap.name === requiredCapability.name,
    );

    if (!capabilityDef?.secrets || capabilityDef.secrets.length === 0) {
      // No secrets to validate
      continue;
    }

    // Check allowlist for each secret
    for (const secret of capabilityDef.secrets) {
      if (secret.readable_by && secret.readable_by.length > 0) {
        // Check if consumer provides any capability in the allowlist
        const hasAccess = checkAllowlist(consumerCapabilities, secret.readable_by);

        if (!hasAccess) {
          return {
            success: false,
            error: formatAccessDeniedError(
              manifest.id,
              requiredCapability.name,
              secret.name,
              consumerCapabilities,
              secret.readable_by,
            ),
          };
        }
      }
      // If readable_by is empty or undefined, secret is accessible to all
    }
  }

  return { success: true };
}

/**
 * Check if consumer capabilities match provider allowlist
 *
 * Policy function (Rule 10.1) - pure logic, no I/O
 *
 * @param consumerCapabilities - Capabilities provided by consumer plugin
 * @param allowlist - Allowlist from provider's secret definition
 * @returns True if any consumer capability is in allowlist
 */
export function checkAllowlist(consumerCapabilities: string[], allowlist: string[]): boolean {
  return consumerCapabilities.some((cap) => allowlist.includes(cap));
}

/**
 * Get provider plugin manifest for a capability
 *
 * Execution function (Rule 10.1) - performs database query
 *
 * @param capabilityName - Name of the capability
 * @param db - Database connection
 * @returns Provider plugin manifest or null if not found
 */
export function getProviderManifest(capabilityName: string, db: Database): PluginManifest | null {
  const result = db
    .prepare(
      `SELECT p.manifest_data
       FROM plugins p
       JOIN capabilities c ON p.id = c.plugin_id
       WHERE c.capability_name = ?
       LIMIT 1`,
    )
    .get(capabilityName) as { manifest_data: string } | undefined;

  if (!result) {
    return null;
  }

  try {
    return JSON.parse(result.manifest_data) as PluginManifest;
  } catch (error) {
    throw new Error(
      `Failed to parse manifest for plugin providing capability ${capabilityName}: ${error instanceof Error ? error.message : 'Invalid JSON'}`,
    );
  }
}

/**
 * Format access denied error message
 *
 * Presentation function (Rule 10.1) - formats output for user
 *
 * @param consumerPluginId - Consumer plugin ID
 * @param capabilityName - Capability name
 * @param secretName - Secret name
 * @param consumerCapabilities - Capabilities provided by consumer
 * @param allowlist - Allowlist from provider
 * @returns Formatted error message
 */
function formatAccessDeniedError(
  consumerPluginId: string,
  capabilityName: string,
  secretName: string,
  consumerCapabilities: string[],
  allowlist: string[],
): string {
  const lines = [
    `Plugin '${consumerPluginId}' cannot access secret '${secretName}' from capability '${capabilityName}'.`,
    '',
    `The ${capabilityName} capability only allows access to plugins that provide: ${allowlist.join(', ')}`,
    '',
    `This plugin provides: ${consumerCapabilities.length > 0 ? consumerCapabilities.join(', ') : '(none)'}`,
    '',
    `To grant access, update the provider plugin's manifest to add one of the consumer's capabilities to the readable_by list.`,
  ];

  return lines.join('\n');
}
