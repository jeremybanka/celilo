/**
 * Plugin import command
 */

import { resolve } from 'node:path';
import { getPluginStoragePath, shortenPath } from '../../config/paths';
import { getDb } from '../../db/client';
import { importPlugin } from '../../plugin/import';
import { getArg, getFlag, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle plugin import command
 *
 * Usage: conductor plugin import <path> [--target <path>]
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handlePluginImport(
  args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor plugin import <path> [--target <path>]`,
    };
  }

  const sourcePath = getArg(args, 0);
  if (!sourcePath) {
    return {
      success: false,
      error: 'Source path is required',
    };
  }

  // Resolve paths
  const resolvedSourcePath = resolve(sourcePath);
  const targetBasePath = getFlag(flags, 'target', getPluginStoragePath());
  const resolvedTargetBasePath = resolve(targetBasePath);

  // Import plugin
  const db = getDb();
  const result = await importPlugin({
    sourcePath: resolvedSourcePath,
    targetBasePath: resolvedTargetBasePath,
    db,
    flags,
  });

  if (!result.success) {
    return {
      success: false,
      error: result.error,
      details: result.details,
    };
  }

  return {
    success: true,
    message: `Successfully imported plugin: ${result.pluginId}\nFiles copied to: ${shortenPath(result.targetPath)}`,
    data: {
      pluginId: result.pluginId,
      targetPath: result.targetPath,
    },
  };
}
