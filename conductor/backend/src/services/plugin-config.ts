/**
 * Plugin configuration service
 * Handles storage and retrieval of plugin configuration values
 * Supports both primitive types (string, number, boolean) and complex types (arrays, objects)
 */

import { readFile } from 'node:fs/promises';
import { and, eq } from 'drizzle-orm';
import { type DbClient, getDb } from '../db/client';
import { pluginConfigs, plugins } from '../db/schema';
import { formatManifestValidationErrors, validateAgainstManifest } from './manifest-validation';
import { formatValidationErrors, validateConfigValue } from './schema-validation';

export interface ConfigValue {
  key: string;
  value: string | number | boolean | unknown[] | Record<string, unknown>;
  isPrimitive: boolean;
}

/**
 * Check if a value is a complex type (array or object)
 */
export function isComplexValue(value: unknown): boolean {
  if (value === null || typeof value !== 'object') {
    return false;
  }

  // Arrays are complex
  if (Array.isArray(value)) {
    return true;
  }

  // Non-empty objects are complex
  return Object.keys(value).length > 0;
}

/**
 * Parse a configuration value
 * Handles @file syntax for reading from files
 * Handles JSON strings for complex types
 */
export async function parseConfigValue(
  valueStr: string,
): Promise<string | number | boolean | unknown[] | Record<string, unknown>> {
  // Handle @file syntax
  if (valueStr.startsWith('@')) {
    const filePath = valueStr.slice(1);
    const fileContent = await readFile(filePath, 'utf-8');
    return JSON.parse(fileContent);
  }

  // Try to parse as JSON (for complex types or JSON strings)
  try {
    const parsed = JSON.parse(valueStr);
    return parsed;
  } catch {
    // Not valid JSON, treat as string
    // Check for boolean values
    if (valueStr === 'true') return true;
    if (valueStr === 'false') return false;

    // Check for number values
    const num = Number(valueStr);
    if (!Number.isNaN(num) && valueStr.trim() !== '') {
      return num;
    }

    // Return as string
    return valueStr;
  }
}

/**
 * Get plugin configuration value
 * Returns parsed value (primitive or complex type)
 */
export function getPluginConfigValue(
  pluginId: string,
  key: string,
  db: DbClient = getDb(),
): ConfigValue | null {
  const config = db
    .select()
    .from(pluginConfigs)
    .where(and(eq(pluginConfigs.pluginId, pluginId), eq(pluginConfigs.key, key)))
    .get();

  if (!config) {
    return null;
  }

  // Check if complex type (stored in valueJson)
  if (config.valueJson) {
    try {
      const parsed = JSON.parse(config.valueJson);
      return {
        key: config.key,
        value: parsed,
        isPrimitive: false,
      };
    } catch (error) {
      throw new Error(
        `Failed to parse config value for ${pluginId}.${config.key}: ${error instanceof Error ? error.message : 'Invalid JSON'}`,
      );
    }
  }

  // Primitive type (stored in value)
  // Parse the string value to correct type
  let parsedValue: string | number | boolean = config.value;

  // Boolean
  if (config.value === 'true') parsedValue = true;
  else if (config.value === 'false') parsedValue = false;
  // Number
  else {
    const num = Number(config.value);
    if (!Number.isNaN(num)) {
      parsedValue = num;
    }
  }

  return {
    key: config.key,
    value: parsedValue,
    isPrimitive: true,
  };
}

/**
 * Get all plugin configuration values
 */
export function getAllPluginConfigValues(pluginId: string, db: DbClient = getDb()): ConfigValue[] {
  const configs = db.select().from(pluginConfigs).where(eq(pluginConfigs.pluginId, pluginId)).all();

  return configs.map((config: typeof pluginConfigs.$inferSelect) => {
    // Check if complex type
    if (config.valueJson) {
      try {
        const parsed = JSON.parse(config.valueJson);
        return {
          key: config.key,
          value: parsed,
          isPrimitive: false,
        };
      } catch (error) {
        throw new Error(
          `Failed to parse config value for ${pluginId}.${config.key}: ${error instanceof Error ? error.message : 'Invalid JSON'}`,
        );
      }
    }

    // Primitive type
    let parsedValue: string | number | boolean = config.value;

    // Boolean
    if (config.value === 'true') parsedValue = true;
    else if (config.value === 'false') parsedValue = false;
    // Number
    else {
      const num = Number(config.value);
      if (!Number.isNaN(num)) {
        parsedValue = num;
      }
    }

    return {
      key: config.key,
      value: parsedValue,
      isPrimitive: true,
    };
  });
}

/**
 * Set plugin configuration value
 * Automatically detects primitive vs complex types and stores appropriately
 */
export async function setPluginConfigValue(
  pluginId: string,
  key: string,
  valueStr: string,
  db: DbClient = getDb(),
): Promise<void> {
  // Parse the value
  const parsedValue = await parseConfigValue(valueStr);

  // Get plugin manifest for validation
  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
  if (!plugin) {
    throw new Error(`Plugin not found: ${pluginId}`);
  }

  const manifest = plugin.manifestData as Record<string, unknown>;
  const variables = manifest.variables as
    | {
        declares?: Array<{
          name: string;
          type?: string;
          minimum?: number;
          maximum?: number;
          pattern?: string;
        }>;
      }
    | undefined;
  const declaredVars = variables?.declares || [];
  const variable = declaredVars.find((v) => v.name === key);

  // Validate against manifest type (if type is declared)
  if (variable?.type) {
    const manifestValidation = validateAgainstManifest(parsedValue, {
      name: variable.name,
      type: variable.type as 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object',
      minimum: variable.minimum,
      maximum: variable.maximum,
      pattern: variable.pattern,
    });

    if (!manifestValidation.valid) {
      throw new Error(formatManifestValidationErrors(manifestValidation.errors || []));
    }
  }

  // Validate against JSON Schema (if schema exists)
  // This provides deeper validation for complex types
  const validation = await validateConfigValue(pluginId, key, parsedValue, db);
  if (!validation.valid) {
    throw new Error(formatValidationErrors(validation.errors || []));
  }

  // Determine if complex type
  const isComplex = isComplexValue(parsedValue);

  // Check if config already exists
  const existingConfig = db
    .select()
    .from(pluginConfigs)
    .where(and(eq(pluginConfigs.pluginId, pluginId), eq(pluginConfigs.key, key)))
    .get();

  if (existingConfig) {
    // Update existing config
    if (isComplex) {
      // Store in valueJson column
      db.update(pluginConfigs)
        .set({
          value: '', // Empty string for complex types
          valueJson: JSON.stringify(parsedValue),
          updatedAt: new Date(),
        })
        .where(eq(pluginConfigs.id, existingConfig.id))
        .run();
    } else {
      // Store in value column
      db.update(pluginConfigs)
        .set({
          value: String(parsedValue),
          valueJson: null,
          updatedAt: new Date(),
        })
        .where(eq(pluginConfigs.id, existingConfig.id))
        .run();
    }
  } else {
    // Insert new config
    if (isComplex) {
      db.insert(pluginConfigs)
        .values({
          pluginId,
          key,
          value: '', // Empty string for complex types
          valueJson: JSON.stringify(parsedValue),
        })
        .run();
    } else {
      db.insert(pluginConfigs)
        .values({
          pluginId,
          key,
          value: String(parsedValue),
          valueJson: null,
        })
        .run();
    }
  }
}

/**
 * Format a config value for display
 */
export function formatConfigValue(configValue: ConfigValue): string {
  if (configValue.isPrimitive) {
    return String(configValue.value);
  }

  // Complex type - format as JSON
  return JSON.stringify(configValue.value, null, 2);
}
