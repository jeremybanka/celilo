/**
 * Capability Access Validation
 * Validates that consumer modules have permission to access capability secrets
 */

import type { Database } from 'bun:sqlite';
import type { ModuleManifest } from '../manifest/schema';
import { isPrivilegedCapability } from '../manifest/validate';

export interface ValidationResult {
  success: boolean;
  error?: string;
  details?: unknown;
}

/**
 * Validate that consumer module can access required capability secrets
 *
 * Execution function (Rule 10.1) - performs database queries
 *
 * @param manifest - Consumer module manifest
 * @param db - Database connection
 * @returns Validation result
 */
export async function validateCapabilityAccess(
  manifest: ModuleManifest,
  db: Database,
): Promise<ValidationResult> {
  // If module doesn't require capabilities, validation passes
  if (!manifest.requires?.capabilities || manifest.requires.capabilities.length === 0) {
    return { success: true };
  }

  // Get list of capabilities this module provides
  const consumerCapabilities = (manifest.provides?.capabilities || []).map((cap) => cap.name);

  // Check each required capability
  for (const requiredCapability of manifest.requires.capabilities) {
    // Framework-granted privileges (e.g. cross_module_read) are not
    // provider-backed — they're gated separately by the allow-list in
    // validatePrivilegedCapabilities. Don't demand a providing module.
    if (isPrivilegedCapability(requiredCapability.name)) {
      continue;
    }

    // Get the provider module's manifest
    const providerManifest = getProviderManifest(requiredCapability.name, db);

    if (!providerManifest) {
      return {
        success: false,
        error: `Required capability '${requiredCapability.name}' not found. No module provides this capability.`,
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
 * @param consumerCapabilities - Capabilities provided by consumer module
 * @param allowlist - Allowlist from provider's secret definition
 * @returns True if any consumer capability is in allowlist
 */
export function checkAllowlist(consumerCapabilities: string[], allowlist: string[]): boolean {
  return consumerCapabilities.some((cap) => allowlist.includes(cap));
}

/**
 * Get provider module manifest for a capability
 *
 * Execution function (Rule 10.1) - performs database query
 *
 * @param capabilityName - Name of the capability
 * @param db - Database connection
 * @returns Provider module manifest or null if not found
 */
export function getProviderManifest(capabilityName: string, db: Database): ModuleManifest | null {
  const result = db
    .prepare(
      `SELECT p.manifest_data
       FROM modules p
       JOIN capabilities c ON p.id = c.module_id
       WHERE c.capability_name = ?
       LIMIT 1`,
    )
    .get(capabilityName) as { manifest_data: string } | undefined;

  if (!result) {
    return null;
  }

  try {
    return JSON.parse(result.manifest_data) as ModuleManifest;
  } catch (error) {
    throw new Error(
      `Failed to parse manifest for module providing capability ${capabilityName}: ${error instanceof Error ? error.message : 'Invalid JSON'}`,
    );
  }
}

/**
 * Format access denied error message
 *
 * Presentation function (Rule 10.1) - formats output for user
 *
 * @param consumerModuleId - Consumer module ID
 * @param capabilityName - Capability name
 * @param secretName - Secret name
 * @param consumerCapabilities - Capabilities provided by consumer
 * @param allowlist - Allowlist from provider
 * @returns Formatted error message
 */
function formatAccessDeniedError(
  consumerModuleId: string,
  capabilityName: string,
  secretName: string,
  consumerCapabilities: string[],
  allowlist: string[],
): string {
  const lines = [
    `Module '${consumerModuleId}' cannot access secret '${secretName}' from capability '${capabilityName}'.`,
    '',
    `The ${capabilityName} capability only allows access to modules that provide: ${allowlist.join(', ')}`,
    '',
    `This module provides: ${consumerCapabilities.length > 0 ? consumerCapabilities.join(', ') : '(none)'}`,
    '',
    `To grant access, update the provider module's manifest to add one of the consumer's capabilities to the readable_by list.`,
  ];

  return lines.join('\n');
}
