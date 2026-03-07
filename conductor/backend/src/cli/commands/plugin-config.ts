/**
 * Plugin config command
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { pluginConfigs, plugins } from '../../db/schema';
import { getArg, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle plugin config set command
 *
 * Usage: conductor plugin config set <plugin-id> <key> <value>
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handlePluginConfigSet(args: string[]): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 3);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor plugin config set <plugin-id> <key> <value>`,
    };
  }

  const pluginId = getArg(args, 0);
  const key = getArg(args, 1);
  const value = getArg(args, 2);

  if (!pluginId || !key || !value) {
    return {
      success: false,
      error: 'Plugin ID, key, and value are required',
    };
  }

  const db = getDb();

  // Check if plugin exists
  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
  if (!plugin) {
    return {
      success: false,
      error: `Plugin not found: ${pluginId}`,
    };
  }

  // Validate key against manifest
  const manifest = plugin.manifestData as Record<string, unknown>;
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
      error: `Invalid config key '${key}' for plugin ${pluginId}.\n\nValid keys: ${validKeys || '(none declared)'}`,
    };
  }

  // Check if config already exists
  const existingConfig = db
    .select()
    .from(pluginConfigs)
    .where(eq(pluginConfigs.pluginId, pluginId))
    .where(eq(pluginConfigs.key, key))
    .get();

  if (existingConfig) {
    // Update existing config
    db.update(pluginConfigs)
      .set({
        value,
        updatedAt: new Date(),
      })
      .where(eq(pluginConfigs.id, existingConfig.id))
      .run();

    return {
      success: true,
      message: `Updated config for ${pluginId}: ${key} = ${value}`,
    };
  }

  // Insert new config
  db.insert(pluginConfigs)
    .values({
      pluginId,
      key,
      value,
    })
    .run();

  return {
    success: true,
    message: `Set config for ${pluginId}: ${key} = ${value}`,
  };
}

/**
 * Handle plugin config get command
 *
 * Usage: conductor plugin config get <plugin-id> [key]
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handlePluginConfigGet(args: string[]): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor plugin config get <plugin-id> [key]`,
    };
  }

  const pluginId = getArg(args, 0);
  const key = getArg(args, 1);

  if (!pluginId) {
    return {
      success: false,
      error: 'Plugin ID is required',
    };
  }

  const db = getDb();

  // Check if plugin exists
  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
  if (!plugin) {
    return {
      success: false,
      error: `Plugin not found: ${pluginId}`,
    };
  }

  if (key) {
    // Get specific config value
    const config = db
      .select()
      .from(pluginConfigs)
      .where(eq(pluginConfigs.pluginId, pluginId))
      .where(eq(pluginConfigs.key, key))
      .get();

    if (!config) {
      return {
        success: false,
        error: `Config key not found: ${key}`,
      };
    }

    return {
      success: true,
      message: `${key} = ${config.value}`,
      data: { key, value: config.value },
    };
  }

  // Get all config for plugin
  const configs = db.select().from(pluginConfigs).where(eq(pluginConfigs.pluginId, pluginId)).all();

  if (configs.length === 0) {
    return {
      success: true,
      message: `No configuration set for ${pluginId}`,
    };
  }

  const lines = [`Configuration for ${pluginId}:`, ''];
  for (const config of configs) {
    lines.push(`${config.key} = ${config.value}`);
  }

  return {
    success: true,
    message: lines.join('\n'),
    data: configs,
  };
}
