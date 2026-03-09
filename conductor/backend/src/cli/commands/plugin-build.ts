/**
 * Plugin build command
 *
 * Executes plugin build scripts (Ansible playbooks) for imported plugins
 */

import { getDb } from '../../db/client';
import { buildPluginFromSource } from '../../services/plugin-build';
import { getArg, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle plugin build command
 *
 * Usage:
 *   conductor plugin build <plugin-id>
 *
 * @param args - Command arguments
 * @param flags - Command flags (unused)
 * @returns Command result
 */
export async function handlePluginBuild(
  args: string[],
  _flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage:\n  conductor plugin build <plugin-id>`,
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
  const result = await buildPluginFromSource(pluginId, db);

  if (!result.success) {
    return {
      success: false,
      error: result.error || 'Build failed',
    };
  }

  return {
    success: true,
    message: `✓ Build successful\nArtifacts: ${result.artifacts?.join(', ') || 'none'}`,
    data: {
      artifacts: result.artifacts,
    },
  };
}
