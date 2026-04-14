/**
 * Module import command
 */

import { resolve } from 'node:path';
import { getModuleStoragePath, shortenPath } from '../../config/paths';
import { getDb } from '../../db/client';
import { importModule } from '../../module/import';
import { getArg, getFlag, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';
import { generateTypesForImportedModule } from './module-types';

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

  // Belt-and-suspenders: regenerate the module's conductor/types.d.ts so
  // the imported module can never have stale types. Non-fatal on error —
  // a codegen failure should not abort a successful import.
  const typesPath = await generateTypesForImportedModule(result.targetPath);
  const typesMessage = typesPath ? `\nGenerated types: ${shortenPath(typesPath)}` : '';

  return {
    success: true,
    message: `Successfully imported module: ${result.moduleId}\nFiles copied to: ${shortenPath(result.targetPath)}${typesMessage}`,
    data: {
      moduleId: result.moduleId,
      targetPath: result.targetPath,
      typesPath: typesPath ?? undefined,
    },
  };
}
