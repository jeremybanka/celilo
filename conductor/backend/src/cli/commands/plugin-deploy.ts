/**
 * Plugin deploy command
 *
 * Deploys plugin to infrastructure (Terraform + Ansible)
 */

import { getDb } from '../../db/client';
import { deployPlugin } from '../../services/plugin-deploy';
import { getArg, hasFlag, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle plugin deploy command
 *
 * Usage:
 *   conductor plugin deploy <plugin-id> [--no-interactive] [--debug]
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handlePluginDeploy(
  args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage:\n  conductor plugin deploy <plugin-id> [--no-interactive]`,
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
  const noInteractive = hasFlag(flags, 'no-interactive');
  const debug = hasFlag(flags, 'debug');

  const result = await deployPlugin(pluginId, db, { noInteractive, debug });

  if (!result.success) {
    return {
      success: false,
      error: result.error || 'Deployment failed',
      details: result.phases,
    };
  }

  return {
    success: true,
    message: `✓ Plugin '${pluginId}' deployed successfully (INSTALLED)\n\n  Run health checks: conductor plugin health ${pluginId}`,
    data: result.phases,
  };
}
