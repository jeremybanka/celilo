/**
 * Plugin build command
 *
 * Supports two modes:
 * 1. Package building: `conductor plugin build <source-directory>` (creates .netapp)
 * 2. Plugin building: `conductor plugin build <plugin-id>` (executes build scripts)
 */

import { resolve } from 'node:path';
import { getDb } from '../../db/client';
import { buildPlugin } from '../../plugin/packaging/build';
import { buildPluginFromSource } from '../../services/plugin-build';
import { getArg, getFlag, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Determine if argument is a path or plugin ID
 * Policy function - string analysis
 *
 * @param arg - Command argument
 * @returns True if argument is a path (contains / or .)
 */
function isPath(arg: string): boolean {
  return arg.includes('/') || arg.includes('.');
}

/**
 * Handle plugin build command
 *
 * Usage:
 *   conductor plugin build <source-directory> [--output <path>]  # Package building
 *   conductor plugin build <plugin-id>                           # Plugin building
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
      error: `${error}\n\nUsage:\n  conductor plugin build <source-directory> [--output <path>]  # Package building\n  conductor plugin build <plugin-id>                           # Execute build scripts`,
    };
  }

  const arg = getArg(args, 0);
  if (!arg) {
    return {
      success: false,
      error: 'Source directory or plugin ID is required',
    };
  }

  // Detect mode based on argument format
  if (isPath(arg)) {
    // Mode 1: Package building (create .netapp file)
    const resolvedSourceDir = resolve(arg);
    const outputPath = getFlag(flags, 'output');
    const resolvedOutputPath = outputPath ? resolve(outputPath as string) : undefined;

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

  // Mode 2: Plugin building (execute build scripts)
  const pluginId = arg;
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
