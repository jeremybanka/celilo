/**
 * Plugin remove command
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { plugins } from '../../db/schema';
import { deallocateForPlugin } from '../../ipam/auto-allocator';
import { getArg, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle plugin remove command
 *
 * Usage: conductor plugin remove <id>
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handlePluginRemove(args: string[]): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor plugin remove <id>`,
    };
  }

  const pluginId = getArg(args, 0);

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

  // Deallocate IPAM resources (if any)
  await deallocateForPlugin(pluginId, db);

  // Delete plugin (cascade will remove configs, secrets, etc.)
  db.delete(plugins).where(eq(plugins.id, pluginId)).run();

  return {
    success: true,
    message: `Successfully removed plugin: ${pluginId}`,
  };
}
