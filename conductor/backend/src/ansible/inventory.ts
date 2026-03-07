import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import type { Database } from 'bun:sqlite';
import { pluginConfigs, systemConfig } from '../db/schema';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sqlite';

/**
 * Inventory generation result
 */
export interface InventoryResult {
  success: boolean;
  error?: string;
  details?: unknown;
  files?: string[];
}

/**
 * Inventory host definition
 */
export interface InventoryHost {
  hostname: string;
  ansibleHost: string;
  ansibleUser: string;
  groups: string[];
}

/**
 * Generate hosts.ini file in INI format
 *
 * Presentation function (Rule 10.1) - formats inventory structure
 *
 * @param hosts - Array of inventory host definitions
 * @returns INI format string
 */
export function generateHostsIni(hosts: InventoryHost[]): string {
  const lines: string[] = [];

  // Group hosts by their groups
  const groupMap = new Map<string, InventoryHost[]>();

  for (const host of hosts) {
    for (const group of host.groups) {
      if (!groupMap.has(group)) {
        groupMap.set(group, []);
      }
      groupMap.get(group)?.push(host);
    }
  }

  // Generate INI sections for each group
  for (const [group, groupHosts] of groupMap) {
    lines.push(`[${group}]`);
    for (const host of groupHosts) {
      lines.push(
        `${host.hostname} ansible_host=${host.ansibleHost} ansible_user=${host.ansibleUser}`,
      );
    }
    lines.push(''); // Blank line between groups
  }

  // Add [all:vars] section with common variables
  lines.push('[all:vars]');
  lines.push('ansible_python_interpreter=/usr/bin/python3');
  lines.push('');

  return lines.join('\n');
}

/**
 * Generate host_vars YAML file
 *
 * Presentation function - formats host variables as YAML
 *
 * @param vars - Host variable object (supports primitives, arrays, nested objects)
 * @param hostname - Optional hostname for comment
 * @returns YAML format string
 */
export function generateHostVarsYaml(vars: Record<string, unknown>, hostname?: string): string {
  const yamlContent = stringifyYaml(vars, {
    indent: 2,
    lineWidth: 0, // Don't wrap long lines
    sortMapEntries: true, // Deterministic output for testing
  });
  const comment = hostname ? `# Host-specific variables for ${hostname}` : '';
  return `---\n${comment ? `${comment}\n` : ''}${yamlContent}`;
}

/**
 * Generate group_vars/all.yml with system configuration
 *
 * Presentation function - formats system config as YAML
 *
 * @param systemVars - System configuration object
 * @returns YAML format string
 */
export function generateGroupVarsYaml(systemVars: Record<string, unknown>): string {
  const yamlContent = stringifyYaml(systemVars, {
    indent: 2,
    lineWidth: 0,
    sortMapEntries: true,
  });
  return `---\n# System-wide variables available to all hosts\n${yamlContent}`;
}

/**
 * Parse plugin config value into appropriate type
 *
 * Policy function - normalizes config values
 *
 * @param value - Raw config value string
 * @returns Parsed value (string, number, boolean, or JSON-parsed object/array)
 */
export function parseConfigValue(value: string): unknown {
  // Try to parse as JSON (handles arrays, objects, numbers, booleans)
  try {
    return JSON.parse(value);
  } catch {
    // Not JSON, return as string
    return value;
  }
}

/**
 * Sort object keys alphabetically (recursively for nested objects)
 *
 * Policy function - ensures deterministic output
 *
 * @param obj - Object to sort
 * @returns New object with sorted keys
 */
function sortObjectKeys(obj: Record<string, unknown>): Record<string, unknown> {
  const sorted: Record<string, unknown> = {};
  const keys = Object.keys(obj).sort();

  for (const key of keys) {
    const value = obj[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      sorted[key] = sortObjectKeys(value as Record<string, unknown>);
    } else {
      sorted[key] = value;
    }
  }

  return sorted;
}

/**
 * Build host variables from plugin configuration
 *
 * Planning function (Rule 10.1) - transforms DB config into host vars structure
 *
 * @param pluginId - Plugin identifier
 * @param db - Database connection
 * @returns Host variables object with sorted keys
 */
export function buildHostVars(
  pluginId: string,
  db: Database,
): Record<string, unknown> {
  const orm = drizzle(db);

  // Get all plugin config, ordered by key for deterministic output
  const configs = orm
    .select()
    .from(pluginConfigs)
    .where(eq(pluginConfigs.pluginId, pluginId))
    .all();

  const vars: Record<string, unknown> = {};

  for (const config of configs) {
    // Skip inventory-specific keys (handled separately)
    if (config.key.startsWith('inventory.')) {
      continue;
    }

    // Parse value from correct column
    let parsedValue: unknown;
    if (config.valueJson) {
      // Complex type stored in valueJson
      parsedValue = JSON.parse(config.valueJson);
    } else {
      // Primitive type stored in value
      parsedValue = parseConfigValue(config.value);
    }

    // Store with underscore naming
    const key = config.key.replace(/\./g, '_');
    vars[key] = parsedValue;
  }

  // Sort keys alphabetically for deterministic YAML output
  return sortObjectKeys(vars);
}

/**
 * Build system variables from system configuration
 *
 * Planning function - transforms DB system config into group vars
 *
 * @param db - Database connection
 * @returns System variables object with sorted keys
 */
export function buildSystemVars(db: Database): Record<string, unknown> {
  const orm = drizzle(db);

  const configs = orm.select().from(systemConfig).all();

  const vars: Record<string, unknown> = {};

  for (const config of configs) {
    // Convert dot notation to underscore for Ansible variables
    const key = config.key.replace(/\./g, '_');
    vars[key] = parseConfigValue(config.value);
  }

  // Sort keys alphabetically for deterministic YAML output
  return sortObjectKeys(vars);
}

/**
 * Extract inventory host definition from plugin config
 *
 * Planning function - extracts inventory metadata from config
 *
 * @param pluginId - Plugin identifier
 * @param db - Database connection
 * @returns Inventory host definition or null if not configured
 */
export function extractInventoryHost(
  pluginId: string,
  db: Database,
): InventoryHost | null {
  const orm = drizzle(db);

  // Get inventory.* config keys
  const configs = orm
    .select()
    .from(pluginConfigs)
    .where(eq(pluginConfigs.pluginId, pluginId))
    .all();

  const inventoryConfig: Record<string, unknown> = {};
  for (const config of configs) {
    if (config.key.startsWith('inventory.')) {
      const subKey = config.key.replace('inventory.', '');
      // Parse value from correct column (same logic as buildHostVars)
      if (config.valueJson) {
        // Complex type stored in valueJson
        inventoryConfig[subKey] = JSON.parse(config.valueJson);
      } else {
        // Primitive type stored in value
        inventoryConfig[subKey] = config.value;
      }
    }
  }

  // Validate required fields
  const hostname = inventoryConfig.hostname as string | undefined;
  const ansibleHost = inventoryConfig.ansible_host as string | undefined;
  const ansibleUser = inventoryConfig.ansible_user as string | undefined;

  if (!hostname || !ansibleHost || !ansibleUser) {
    return null;
  }

  // Parse groups (could be array already or comma-separated string)
  let groups: string[] = [];
  const groupsValue = inventoryConfig.groups;
  if (groupsValue) {
    if (Array.isArray(groupsValue)) {
      // Already an array (from valueJson)
      groups = groupsValue as string[];
    } else if (typeof groupsValue === 'string') {
      try {
        // Try parsing as JSON
        groups = JSON.parse(groupsValue);
      } catch {
        // Fallback to comma-separated
        groups = groupsValue.split(',').map((g) => g.trim());
      }
    }
  }

  return {
    hostname,
    ansibleHost,
    ansibleUser,
    groups,
  };
}

/**
 * Generate Ansible inventory structure for a plugin
 *
 * Execution function (Rule 10.1) - performs file I/O
 *
 * @param pluginId - Plugin identifier
 * @param outputPath - Base output path (e.g., /tmp/conductor/plugins/homebridge/generated)
 * @param db - Database connection
 * @returns Generation result with list of created files
 */
export async function generateInventory(
  pluginId: string,
  outputPath: string,
  db: Database,
): Promise<InventoryResult> {
  try {
    const inventoryPath = join(outputPath, 'ansible/inventory');
    await mkdir(inventoryPath, { recursive: true });

    const createdFiles: string[] = [];

    // Extract inventory host definition
    const host = extractInventoryHost(pluginId, db);
    if (!host) {
      // No inventory configured - this is not an error, just skip
      return {
        success: true,
        files: [],
      };
    }

    // Generate hosts.ini
    const hostsIni = generateHostsIni([host]);
    await writeFile(join(inventoryPath, 'hosts.ini'), hostsIni, 'utf-8');
    createdFiles.push('ansible/inventory/hosts.ini');

    // Generate host_vars/<hostname>.yml
    const hostVars = buildHostVars(pluginId, db);
    if (Object.keys(hostVars).length > 0) {
      const hostVarsPath = join(inventoryPath, 'host_vars');
      await mkdir(hostVarsPath, { recursive: true });

      const hostVarsYaml = generateHostVarsYaml(hostVars, host.hostname);
      await writeFile(join(hostVarsPath, `${host.hostname}.yml`), hostVarsYaml, 'utf-8');
      createdFiles.push(`ansible/inventory/host_vars/${host.hostname}.yml`);
    }

    // Generate group_vars/all.yml with system config
    const systemVars = buildSystemVars(db);
    if (Object.keys(systemVars).length > 0) {
      const groupVarsPath = join(inventoryPath, 'group_vars');
      await mkdir(groupVarsPath, { recursive: true });

      const groupVarsYaml = generateGroupVarsYaml(systemVars);
      await writeFile(join(groupVarsPath, 'all.yml'), groupVarsYaml, 'utf-8');
      createdFiles.push('ansible/inventory/group_vars/all.yml');
    }

    return {
      success: true,
      files: createdFiles,
    };
  } catch (error) {
    return {
      success: false,
      error: 'Failed to generate inventory',
      details: error,
    };
  }
}
