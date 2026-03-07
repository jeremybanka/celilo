/**
 * Plugin build command
 */

import { resolve } from 'node:path';
import { buildPlugin } from '../../plugin/packaging/build';
import { getArg, getFlag, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle plugin build command
 *
 * Usage: conductor plugin build <source-directory> [--output <path>]
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handlePluginBuild(
  args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor plugin build <source-directory> [--output <path>]`,
    };
  }

  const sourceDir = getArg(args, 0);
  if (!sourceDir) {
    return {
      success: false,
      error: 'Source directory is required',
    };
  }

  // Resolve paths
  const resolvedSourceDir = resolve(sourceDir);
  const outputPath = getFlag(flags, 'output');
  const resolvedOutputPath = outputPath ? resolve(outputPath as string) : undefined;

  // Build plugin
  const result = await buildPlugin({
    sourceDir: resolvedSourceDir,
    outputPath: resolvedOutputPath,
  });

  if (!result.success) {
    return {
      success: false,
      error: result.error || 'Build failed',
    };
  }

  return {
    success: true,
    message: `Successfully built plugin package: ${result.packagePath}`,
    data: {
      packagePath: result.packagePath,
    },
  };
}
