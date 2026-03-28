/**
 * Module import command
 */

import { resolve } from 'node:path';
import { getModuleStoragePath, shortenPath } from '../../config/paths';
import { getDb } from '../../db/client';
import { importModule } from '../../module/import';
import { getArg, getFlag, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle module import command
 *
 * Usage: conductor module import <path> [--target <path>]
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handleModuleImport(
  args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor module import <path> [--target <path>]`,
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
  const targetBasePath = getFlag(flags, 'target', getModuleStoragePath());
  const resolvedTargetBasePath = resolve(targetBasePath);

  // Import module
  const db = getDb();
  const result = await importModule({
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
    message: `Successfully imported module: ${result.moduleId}\nFiles copied to: ${shortenPath(result.targetPath)}`,
    data: {
      moduleId: result.moduleId,
      targetPath: result.targetPath,
    },
  };
}
