/**
 * Module deploy command
 *
 * Deploys module to infrastructure (Terraform + Ansible)
 */

import { getDb } from '../../db/client';
import { deployModule } from '../../services/module-deploy';
import { getArg, hasFlag, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle module deploy command
 *
 * Usage:
 *   conductor module deploy <module-id> [--no-interactive] [--debug]
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handleModuleDeploy(
  args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage:\n  conductor module deploy <module-id> [--no-interactive]`,
    };
  }

  const moduleId = getArg(args, 0);
  if (!moduleId) {
    return {
      success: false,
      error: 'Module ID is required',
    };
  }

  const db = getDb();
  const noInteractive = hasFlag(flags, 'no-interactive');
  const debug = hasFlag(flags, 'debug');

  const result = await deployModule(moduleId, db, { noInteractive, debug });

  if (!result.success) {
    return {
      success: false,
      error: result.error || 'Deployment failed',
      details: result.phases,
    };
  }

  return {
    success: true,
    message: `✓ Module '${moduleId}' deployed successfully`,
    data: result.phases,
  };
}
