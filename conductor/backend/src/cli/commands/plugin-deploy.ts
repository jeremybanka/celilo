/**
 * Plugin deploy command
 *
 * Deploys plugin to infrastructure (Terraform + Ansible)
 */

import { getDb } from '../../db/client';
import { deployPlugin } from '../../services/plugin-deploy';
import { getArg, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle plugin deploy command
 *
 * Usage:
 *   conductor plugin deploy <plugin-id>
 *
 * @param args - Command arguments
 * @param _flags - Command flags (unused)
 * @returns Command result
 */
export async function handlePluginDeploy(
	args: string[],
	_flags: Record<string, string | boolean>,
): Promise<CommandResult> {
	// Validate arguments
	const error = validateRequiredArgs(args, 1);
	if (error) {
		return {
			success: false,
			error: `${error}\n\nUsage:\n  conductor plugin deploy <plugin-id>`,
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
	const result = await deployPlugin(pluginId, db);

	if (!result.success) {
		return {
			success: false,
			error: result.error || 'Deployment failed',
			details: result.phases,
		};
	}

	return {
		success: true,
		message: `✓ Plugin '${pluginId}' deployed successfully`,
		data: result.phases,
	};
}
