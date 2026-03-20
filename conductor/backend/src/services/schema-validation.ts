/**
 * Schema validation service
 * Validates plugin configuration values against JSON Schema definitions
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import Ajv, { type ValidateFunction } from 'ajv';
import { eq } from 'drizzle-orm';
import { type DbClient, getDb } from '../db/client';
import { plugins } from '../db/schema';

const ajv = new Ajv({ allErrors: true, strict: false });

interface ValidationResult {
  valid: boolean;
  errors?: string[];
}

/**
 * Get plugin source path from database
 */
function getPluginSourcePath(pluginId: string, db: DbClient = getDb()): string | null {
  try {
    const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
    return plugin?.sourcePath || null;
  } catch (error) {
    // If database access fails, validation will be skipped (schema not found)
    console.error(`Failed to get plugin source path for ${pluginId}:`, error);
    return null;
  }
}

/**
 * Load JSON Schema for a plugin
 * Looks for schema/user_config.json in the plugin directory
 */
async function loadPluginSchema(
  pluginId: string,
  db: DbClient = getDb(),
): Promise<Record<string, unknown> | null> {
  const sourcePath = getPluginSourcePath(pluginId, db);
  if (!sourcePath) {
    return null;
  }

  const schemaPath = join(sourcePath, 'schema', 'user_config.json');
  if (!existsSync(schemaPath)) {
    return null;
  }

  try {
    const schemaContent = await readFile(schemaPath, 'utf-8');
    try {
      return JSON.parse(schemaContent) as Record<string, unknown>;
    } catch (parseError) {
      console.error(
        `Failed to parse user_config.json schema for ${pluginId}:`,
        parseError instanceof Error ? parseError.message : parseError,
      );
      return null;
    }
  } catch (error) {
    console.error(`Failed to load schema for ${pluginId}:`, error);
    return null;
  }
}

/**
 * Get JSON Schema for a specific property
 * Extracts the property schema from the plugin's user_config.json
 */
async function getPropertySchema(
  pluginId: string,
  propertyName: string,
  db: DbClient = getDb(),
): Promise<Record<string, unknown> | null> {
  const schema = await loadPluginSchema(pluginId, db);
  if (!schema) {
    return null;
  }

  const properties = schema.properties as Record<string, unknown> | undefined;
  if (!properties) {
    return null;
  }

  return (properties[propertyName] as Record<string, unknown>) || null;
}

/**
 * Validate a configuration value against its schema
 *
 * @param pluginId - Plugin ID
 * @param key - Configuration key
 * @param value - Value to validate (already parsed)
 * @param db - Database client (defaults to singleton)
 * @returns Validation result with errors if invalid
 */
export async function validateConfigValue(
  pluginId: string,
  key: string,
  value: unknown,
  db: DbClient = getDb(),
): Promise<ValidationResult> {
  // Load property schema
  const propertySchema = await getPropertySchema(pluginId, key, db);

  // If no schema exists, validation passes (schema is optional)
  if (!propertySchema) {
    return { valid: true };
  }

  // Compile and validate
  let validate: ValidateFunction;
  try {
    validate = ajv.compile(propertySchema);
  } catch (error) {
    // Schema compilation error - invalid schema definition
    return {
      valid: false,
      errors: [
        `Invalid schema for property ${key}: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }

  const valid = validate(value);

  if (!valid && validate.errors) {
    const errors = validate.errors.map((err) => {
      const path = err.instancePath ? `${err.instancePath} ` : '';
      return `${path}${err.message}`;
    });
    return { valid: false, errors };
  }

  return { valid: true };
}

/**
 * Format validation errors for display
 */
export function formatValidationErrors(errors: string[]): string {
  if (errors.length === 0) {
    return 'Validation failed';
  }

  if (errors.length === 1) {
    return `Validation error: ${errors[0]}`;
  }

  return `Validation errors:\n${errors.map((err) => `  - ${err}`).join('\n')}`;
}
