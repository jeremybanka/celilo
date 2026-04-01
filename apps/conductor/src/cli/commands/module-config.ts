/**
 * Module config command
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { modules } from '../../db/schema';
import {
  formatConfigValue,
  getAllModuleConfigValues,
  getModuleConfigValue,
  setModuleConfigValue,
} from '../../services/module-config';
import { getArg, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle module config set command
 *
 * Usage: conductor module config set <module-id> <key> <value>
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handleModuleConfigSet(args: string[]): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 3);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor module config set <module-id> <key> <value>`,
    };
  }

  const moduleId = getArg(args, 0);
  const key = getArg(args, 1);
  const value = getArg(args, 2);

  if (!moduleId || !key || !value) {
    return {
      success: false,
      error: 'Module ID, key, and value are required',
    };
  }

  const db = getDb();

  // Check if module exists
  const module = db.select().from(modules).where(eq(modules.id, moduleId)).get();
  if (!module) {
    return {
      success: false,
      error: `Module not found: ${moduleId}`,
    };
  }

  // Validate key against manifest
  const manifest = module.manifestData as Record<string, unknown>;
  const variables = manifest.variables as
    | { declares?: Array<{ name: string; required?: boolean; default?: string }> }
    | undefined;
  const declaredVars = variables?.declares || [];

  // Check if key is declared in manifest
  const declaredVar = declaredVars.find((v) => v.name === key);
  if (!declaredVar) {
    const validKeys = declaredVars.map((v) => v.name).join(', ');
    return {
      success: false,
      error: `Invalid config key '${key}' for module ${moduleId}.\n\nValid keys: ${validKeys || '(none declared)'}`,
    };
  }

  // Set config value using service (handles primitive and complex types)
  try {
    await setModuleConfigValue(moduleId, key, value);

    return {
      success: true,
      message: `Set config for ${moduleId}: ${key}`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to set config: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Handle module config get command
 *
 * Usage: conductor module config get <module-id> [key]
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handleModuleConfigGet(args: string[]): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor module config get <module-id> [key]`,
    };
  }

  const moduleId = getArg(args, 0);
  const key = getArg(args, 1);

  if (!moduleId) {
    return {
      success: false,
      error: 'Module ID is required',
    };
  }

  const db = getDb();

  // Check if module exists
  const module = db.select().from(modules).where(eq(modules.id, moduleId)).get();
  if (!module) {
    return {
      success: false,
      error: `Module not found: ${moduleId}`,
    };
  }

  if (key) {
    // Get specific config value
    const configValue = getModuleConfigValue(moduleId, key);

    if (!configValue) {
      return {
        success: false,
        error: `Config key not found: ${key}`,
      };
    }

    const formatted = formatConfigValue(configValue);

    return {
      success: true,
      message: `${key} = ${formatted}`,
      data: { key, value: configValue.value },
    };
  }

  // Get all config for module
  const configs = getAllModuleConfigValues(moduleId);

  if (configs.length === 0) {
    return {
      success: true,
      message: `No configuration set for ${moduleId}`,
    };
  }

  const lines = [`Configuration for ${moduleId}:`, ''];
  for (const config of configs) {
    const formatted = formatConfigValue(config);
    lines.push(`${config.key} = ${formatted}`);
  }

  return {
    success: true,
    message: lines.join('\n'),
    data: configs.map((c) => ({ key: c.key, value: c.value })),
  };
}
