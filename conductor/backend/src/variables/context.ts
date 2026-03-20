import { eq } from 'drizzle-orm';
import { getWellKnownCapability, isWellKnown } from '../capabilities/well-known';
import { getDb } from '../db/client';
import type { DbClient } from '../db/client';
import {
  capabilities,
  pluginConfigs,
  plugins,
  secrets,
  systemConfig,
  systemSecrets,
} from '../db/schema';
import { allocateResources, getAllocation } from '../ipam/allocator';
import type { PluginManifest } from '../manifest/schema';
import { decryptSecret } from '../secrets/encryption';
import { getOrCreateMasterKey } from '../secrets/master-key';
import { applyDeclarativeDerivations } from './declarative-derivation';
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
 * Auto-assign hostname and zone from well-known capabilities
 * Policy function - derives values from capability registry
 *
 * Phase 0 Part 4: Zero-config systems
 * If plugin provides a well-known capability, auto-assign:
 * - hostname from canonical_hostname
 * - zone from required_zone
 *
 * Only assigns if not already set (explicit config wins)
 *
 * @param manifest - Plugin manifest
 * @param selfConfig - Current plugin configuration
 * @param db - Database client for hostname conflict detection
 * @returns Object with assigned hostname and zone (if any)
 * @throws Error if hostname conflict or zone enforcement fails
 */
async function autoAssignFromWellKnown(
  manifest: PluginManifest,
  selfConfig: Record<string, string>,
  _pluginId: string,
  _db: DbClient,
): Promise<{ hostname?: string; zone?: string }> {
  const providedCapabilities = manifest.provides?.capabilities ?? [];
  const result: { hostname?: string; zone?: string } = {};

  // Find first well-known capability (priority order)
  // Note: Capability uniqueness and zone enforcement are validated at import time
  for (const capability of providedCapabilities) {
    if (!isWellKnown(capability.name)) {
      continue;
    }

    const wellKnown = getWellKnownCapability(capability.name);

    // Determine current zone (from config or manifest)
    const currentZone = selfConfig.zone || manifest.resources?.machine?.zone;

    // Auto-assign hostname if not already set
    if (!selfConfig.hostname) {
      result.hostname = wellKnown.canonical_hostname;
    }

    // Auto-assign zone if not already set (in config or manifest)
    if (!currentZone) {
      result.zone = wellKnown.required_zone;
    }

    // Only process first well-known capability (deterministic)
    break;
  }

  return result;
}

/**
 * Determine if plugin needs IPAM auto-allocation
 * Policy function - checks manifest and config
 *
 * A plugin needs IPAM if:
 * 1. It declares vmid and container_ip variables (container-based), AND
 * 2. These values are not already set in plugin config
 *
 * @param manifest - Plugin manifest
 * @param selfConfig - Current plugin configuration
 * @returns true if IPAM allocation needed
 */
function needsIpamAllocation(
  manifest: PluginManifest,
  selfConfig: Record<string, string>,
): boolean {
  const variables = manifest.variables?.declares ?? [];

  const hasVmid = variables.some((v) => v.name === 'vmid');
  const hasContainerIp = variables.some((v) => v.name === 'container_ip');

  // Plugin must declare both vmid and container_ip to be container-based
  if (!hasVmid || !hasContainerIp) {
    return false;
  }

  // Check if already allocated (both must be present)
  const vmidSet = selfConfig.vmid !== undefined && selfConfig.vmid !== '';
  const ipSet = selfConfig.container_ip !== undefined && selfConfig.container_ip !== '';

  // Need allocation if either is missing
  return !vmidSet || !ipSet;
}

/**
 * Determine network zone for plugin
 * Policy function - extracts zone from manifest or config
 *
 * Zone determination priority:
 * 1. Explicit zone in plugin config (user override)
 * 2. VM resources zone in manifest
 * 3. Default to 'dmz'
 *
 * @param manifest - Plugin manifest
 * @param selfConfig - Current plugin configuration
 * @returns Network zone ('dmz', 'app', 'secure', or 'internal')
 */
function determinePluginZone(
  manifest: PluginManifest,
  selfConfig: Record<string, string>,
): 'dmz' | 'app' | 'secure' | 'internal' {
  // Priority 1: Explicit zone in config
  if (selfConfig.zone) {
    const zone = selfConfig.zone;
    if (zone === 'dmz' || zone === 'app' || zone === 'secure' || zone === 'internal') {
      return zone;
    }
  }

  // Priority 2: VM resources zone in manifest
  const vmZone = manifest.resources?.machine?.zone;
  if (vmZone === 'dmz' || vmZone === 'app' || vmZone === 'secure' || vmZone === 'internal') {
    return vmZone;
  }

  // Default: dmz (public-facing services)
  return 'dmz';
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

  // Well-known capability auto-assignment (Phase 0 Part 4)
  // Auto-assign hostname and zone if plugin provides well-known capability
  if (plugin?.manifestData) {
    const manifest = plugin.manifestData as PluginManifest;
    const assigned = await autoAssignFromWellKnown(manifest, selfConfig, pluginId, db);

    // Store assigned values in plugin config
    if (assigned.hostname) {
      await db
        .insert(pluginConfigs)
        .values({ pluginId, key: 'hostname', value: assigned.hostname })
        .onConflictDoUpdate({
          target: [pluginConfigs.pluginId, pluginConfigs.key],
          set: { value: assigned.hostname },
        });
      selfConfig.hostname = assigned.hostname;
    }

    if (assigned.zone) {
      await db
        .insert(pluginConfigs)
        .values({ pluginId, key: 'zone', value: assigned.zone })
        .onConflictDoUpdate({
          target: [pluginConfigs.pluginId, pluginConfigs.key],
          set: { value: assigned.zone },
        });
      selfConfig.zone = assigned.zone;
    }
  }

  // Variable defaults (Phase 0 Part 4)
  // Auto-apply default values from variable declarations if not already configured
  if (plugin?.manifestData) {
    const manifest = plugin.manifestData as PluginManifest;
    const variables = manifest.variables?.declares ?? [];

    for (const variable of variables) {
      // Only apply if variable has a default and config doesn't already have it
      if (variable.default !== undefined && !selfConfig[variable.name]) {
        const valueStr = String(variable.default);

        await db
          .insert(pluginConfigs)
          .values({ pluginId, key: variable.name, value: valueStr })
          .onConflictDoUpdate({
            target: [pluginConfigs.pluginId, pluginConfigs.key],
            set: { value: valueStr },
          });

        selfConfig[variable.name] = valueStr;
      }
    }
  }

  // VM resource defaults (Phase 0 Part 4)
  // Auto-apply VM resource defaults from manifest if not already configured
  if (plugin?.manifestData) {
    const manifest = plugin.manifestData as PluginManifest;
    const machineResources = manifest.resources?.machine;

    if (machineResources) {
      // Map manifest fields to plugin variable names and apply defaults
      const resourceMappings: Array<{
        manifestKey: keyof typeof machineResources;
        configKey: string;
      }> = [
        { manifestKey: 'cpu', configKey: 'cores' }, // manifest.resources.machine.cpu → cores variable
        { manifestKey: 'memory', configKey: 'memory' },
        { manifestKey: 'disk', configKey: 'disk' },
        { manifestKey: 'storage', configKey: 'storage' },
      ];

      for (const { manifestKey, configKey } of resourceMappings) {
        const value = machineResources[manifestKey];

        // Only apply if manifest specifies a value and config doesn't already have it
        if (value !== undefined && !selfConfig[configKey]) {
          const valueStr = String(value);

          await db
            .insert(pluginConfigs)
            .values({ pluginId, key: configKey, value: valueStr })
            .onConflictDoUpdate({
              target: [pluginConfigs.pluginId, pluginConfigs.key],
              set: { value: valueStr },
            });

          selfConfig[configKey] = valueStr;
        }
      }
    }
  }

  // IPAM auto-allocation (Phase 0 Part 4)
  // If plugin declares vmid/container_ip but they're not configured, allocate automatically
  if (plugin?.manifestData) {
    const manifest = plugin.manifestData as PluginManifest;

    if (needsIpamAllocation(manifest, selfConfig)) {
      const zone = determinePluginZone(manifest, selfConfig);

      // Use transaction to ensure atomicity
      await db.transaction(async (tx) => {
        // Check if allocation already exists in ipAllocations table
        const existing = await getAllocation(pluginId, tx);

        let vmid: number;
        let containerIp: string;

        if (existing) {
          // Use existing allocation
          vmid = existing.vmid;
          containerIp = existing.containerIp;
        } else {
          // Allocate new resources (persists to ipAllocations)
          // Type assertion: internal zones are not yet supported by IPAM
          if (zone === 'internal') {
            throw new Error('IPAM allocation not yet supported for internal zone');
          }
          const allocation = await allocateResources(pluginId, zone, tx);
          vmid = allocation.vmid;
          containerIp = allocation.containerIp;
        }

        // Ensure values are in plugin config (upsert to handle existing keys)
        await tx
          .insert(pluginConfigs)
          .values({ pluginId, key: 'vmid', value: String(vmid) })
          .onConflictDoUpdate({
            target: [pluginConfigs.pluginId, pluginConfigs.key],
            set: { value: String(vmid) },
          });

        await tx
          .insert(pluginConfigs)
          .values({ pluginId, key: 'container_ip', value: containerIp })
          .onConflictDoUpdate({
            target: [pluginConfigs.pluginId, pluginConfigs.key],
            set: { value: containerIp },
          });

        // Update selfConfig with allocated values
        selfConfig.vmid = String(vmid);
        selfConfig.container_ip = containerIp;
      });
    }
  }

  // Add VM resources from manifest to selfConfig
  if (plugin?.manifestData) {
    const manifest = plugin.manifestData as Record<string, unknown>;
    const resources = manifest.resources as Record<string, unknown> | undefined;
    if (resources?.machine) {
      // Add resources.machine.* to selfConfig
      const machineResources = resources.machine as Record<string, unknown>;
      for (const [key, value] of Object.entries(machineResources)) {
        selfConfig[`resources.machine.${key}`] = String(value);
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
    let data: unknown;
    if (typeof row.data === 'string') {
      try {
        data = JSON.parse(row.data);
      } catch (error) {
        throw new Error(
          `Failed to parse capability data for ${row.capabilityName}: ${error instanceof Error ? error.message : 'Invalid JSON'}`,
        );
      }
    } else {
      data = row.data;
    }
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
  } catch (_err) {
    // Table might not exist in test/old databases - that's okay
    // System secrets are optional
  }

  // Zone-based networking (Phase 0 Part 4)
  // Auto-derive network config from zone (gateway, vlan, subnet, bridge)
  if (plugin?.manifestData) {
    const manifest = plugin.manifestData as PluginManifest;
    const zone = selfConfig.zone || manifest.resources?.machine?.zone;

    // If zone from manifest but not in selfConfig, store it as first-class config
    if (zone && !selfConfig.zone) {
      await db
        .insert(pluginConfigs)
        .values({ pluginId, key: 'zone', value: zone })
        .onConflictDoUpdate({
          target: [pluginConfigs.pluginId, pluginConfigs.key],
          set: { value: zone },
        });
      selfConfig.zone = zone;
    }

    // Only apply for container-based zones (not external/VPS)
    if (zone && zone !== 'external') {
      const networkFields = ['gateway', 'vlan', 'subnet', 'bridge'];

      for (const field of networkFields) {
        // Only apply if not already configured by user
        if (!selfConfig[field]) {
          const systemConfigKey = `network.${zone}.${field}`;
          const value = systemConfigMap[systemConfigKey];

          if (value) {
            await db
              .insert(pluginConfigs)
              .values({ pluginId, key: field, value })
              .onConflictDoUpdate({
                target: [pluginConfigs.pluginId, pluginConfigs.key],
                set: { value },
              });

            selfConfig[field] = value;
          }
        }
      }
    }
  }

  // Declarative variable derivation (Phase 0 Part 4)
  // Apply template-based derivations from manifest
  if (plugin?.manifestData) {
    const manifest = plugin.manifestData as PluginManifest;
    const context: ResolutionContext = {
      pluginId,
      selfConfig,
      systemConfig: systemConfigMap,
      systemSecrets: systemSecretsMap,
      secrets: secretsMap,
      capabilities: capabilitiesMap,
    };

    // Apply declarative derivations from manifest
    applyDeclarativeDerivations(manifest, context);

    // Persist derived values to database
    for (const [key, value] of Object.entries(context.selfConfig)) {
      if (selfConfig[key] === undefined) {
        await db
          .insert(pluginConfigs)
          .values({ pluginId, key, value })
          .onConflictDoUpdate({
            target: [pluginConfigs.pluginId, pluginConfigs.key],
            set: { value },
          });

        selfConfig[key] = value;
      }
    }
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
