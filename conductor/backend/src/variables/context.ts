import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { capabilities, pluginConfigs, plugins, secrets, systemConfig, systemSecrets } from '../db/schema';
import { decryptSecret } from '../secrets/encryption';
import { getOrCreateMasterKey } from '../secrets/master-key';
import type { ResolutionContext } from './types';

/**
 * Strip CIDR notation from IP address
 * Policy function - pure string manipulation
 *
 * @param ipWithCidr - IP address with optional CIDR (e.g., "10.0.10.10/24")
 * @returns IP address without CIDR (e.g., "10.0.10.10")
 */
function stripCidr(ipWithCidr: string): string {
  const slashIndex = ipWithCidr.indexOf('/');
  if (slashIndex === -1) {
    return ipWithCidr;
  }
  return ipWithCidr.slice(0, slashIndex);
}

/**
 * Auto-derive inventory variables from plugin configuration
 * Policy function - derives values from existing config
 *
 * These variables are automatically available in Ansible templates:
 * - inventory.hostname: Derived from hostname variable
 * - inventory.ansible_host: Derived from container_ip (strips CIDR) or vps_ip
 * - inventory.ansible_user: Defaults to "root"
 * - inventory.groups: Derived from plugin ID
 *
 * @param pluginId - Plugin ID
 * @param selfConfig - Plugin configuration
 * @returns Additional derived variables to merge into selfConfig
 */
function autoDeriveInventoryVariables(
  pluginId: string,
  selfConfig: Record<string, string>,
): Record<string, string> {
  const derived: Record<string, string> = {};

  // Auto-derive hostname from hostname variable
  if (selfConfig.hostname) {
    derived['inventory.hostname'] = selfConfig.hostname;
  }

  // Auto-derive ansible_host from container_ip (strips CIDR) or vps_ip
  if (selfConfig.container_ip) {
    derived['inventory.ansible_host'] = stripCidr(selfConfig.container_ip);
  } else if (selfConfig.vps_ip) {
    // VPS-based plugins use vps_ip directly (no CIDR to strip)
    derived['inventory.ansible_host'] = selfConfig.vps_ip;
  }

  // Auto-derive ansible_user (default: root)
  // Can be overridden by plugin config
  if (!selfConfig['inventory.ansible_user']) {
    derived['inventory.ansible_user'] = 'root';
  }

  // Auto-derive groups from plugin ID
  // Format: plugin ID becomes the primary group
  derived['inventory.groups'] = pluginId;

  return derived;
}

/**
 * Build resolution context for a plugin
 *
 * Execution function (Rule 10.1) - performs database queries
 *
 * @param pluginId - Plugin to build context for
 * @param db - Database client (optional, for testing)
 * @returns Resolution context with all data sources
 */
export async function buildResolutionContext(
  pluginId: string,
  db = getDb(),
): Promise<ResolutionContext> {
  // Fetch plugin manifest for VM resources
  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();

  // Fetch plugin configuration (self)
  const configRows = db
    .select()
    .from(pluginConfigs)
    .where(eq(pluginConfigs.pluginId, pluginId))
    .all();

  const selfConfig: Record<string, string> = {};
  for (const row of configRows) {
    // Handle complex types (stored in valueJson)
    if (row.valueJson) {
      selfConfig[row.key] = row.valueJson; // Store JSON string
    } else {
      selfConfig[row.key] = row.value;
    }
  }

  // Add VM resources from manifest to selfConfig
  if (plugin?.manifestData) {
    const manifest = plugin.manifestData as Record<string, unknown>;
    const resources = manifest.resources as Record<string, unknown> | undefined;
    if (resources?.vm) {
      // Add resources.vm.* to selfConfig
      const vmResources = resources.vm as Record<string, unknown>;
      for (const [key, value] of Object.entries(vmResources)) {
        selfConfig[`resources.vm.${key}`] = String(value);
      }
    }
  }

  // Fetch secrets (encrypted values should be decrypted by caller)
  const secretRows = db.select().from(secrets).where(eq(secrets.pluginId, pluginId)).all();

  const secretsMap: Record<string, string> = {};
  for (const row of secretRows) {
    // Note: In Phase 0, we're storing plaintext for testing
    // Phase 0.5 will add actual encryption/decryption
    secretsMap[row.name] = row.encryptedValue;
  }

  // Fetch all capabilities (for capability variables)
  const capabilityRows = db.select().from(capabilities).all();

  const capabilitiesMap: Record<string, Record<string, unknown>> = {};
  for (const row of capabilityRows) {
    // Parse JSON data if it's a string
    const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
    capabilitiesMap[row.capabilityName] = data as Record<string, unknown>;
  }

  // Fetch system configuration (for $system: variables)
  const systemConfigRows = db.select().from(systemConfig).all();

  const systemConfigMap: Record<string, string> = {};
  for (const row of systemConfigRows) {
    systemConfigMap[row.key] = row.value;
  }

  // Fetch system secrets (for $system_secret: variables)
  const systemSecretsMap: Record<string, string> = {};
  try {
    const systemSecretRows = db.select().from(systemSecrets).all();

    if (systemSecretRows.length > 0) {
      // Get master key for decryption
      const masterKey = await getOrCreateMasterKey();

      for (const row of systemSecretRows) {
        try {
          const decrypted = decryptSecret(
            {
              encryptedValue: row.encryptedValue,
              iv: row.iv,
              authTag: row.authTag,
            },
            masterKey,
          );
          systemSecretsMap[row.key] = decrypted;
        } catch (err) {
          // Log error but continue with other secrets
          console.error(`Failed to decrypt system secret ${row.key}:`, err);
        }
      }
    }
  } catch (err) {
    // Table might not exist in test/old databases - that's okay
    // System secrets are optional
  }

  // Auto-derive inventory variables
  const derivedVars = autoDeriveInventoryVariables(pluginId, selfConfig);

  // Merge derived variables into selfConfig
  // Explicit config takes precedence over derived values
  const finalSelfConfig = { ...derivedVars, ...selfConfig };

  return {
    pluginId,
    selfConfig: finalSelfConfig,
    systemConfig: systemConfigMap,
    systemSecrets: systemSecretsMap,
    secrets: secretsMap,
    capabilities: capabilitiesMap,
  };
}

/**
 * Build resolution context from explicit data (for testing)
 *
 * Policy function - no database access
 *
 * @param pluginId - Plugin ID
 * @param data - Explicit data sources
 * @returns Resolution context
 */
export function buildContextFromData(
  pluginId: string,
  data: {
    selfConfig?: Record<string, string>;
    systemConfig?: Record<string, string>;
    systemSecrets?: Record<string, string>;
    secrets?: Record<string, string>;
    capabilities?: Record<string, Record<string, unknown>>;
  } = {},
): ResolutionContext {
  const selfConfig = data.selfConfig ?? {};

  // Auto-derive inventory variables (same as buildResolutionContext)
  const derivedVars = autoDeriveInventoryVariables(pluginId, selfConfig);

  // Merge derived variables into selfConfig
  // Explicit config takes precedence over derived values
  const finalSelfConfig = { ...derivedVars, ...selfConfig };

  return {
    pluginId,
    selfConfig: finalSelfConfig,
    systemConfig: data.systemConfig ?? {},
    systemSecrets: data.systemSecrets ?? {},
    secrets: data.secrets ?? {},
    capabilities: data.capabilities ?? {},
  };
}
