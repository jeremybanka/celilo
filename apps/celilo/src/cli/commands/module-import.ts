/**
 * Module import command
 */

import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getModuleStoragePath, shortenPath } from '../../config/paths';
import { getDb } from '../../db/client';
import { importModule } from '../../module/import';
import { getArg, getFlag } from '../parser';
import type { CommandResult } from '../types';
import { generateTypesForImportedModule } from './module-types';

const USAGE = `Usage:
  celilo module import file <path>              Import from local filesystem
  celilo module import public-registry <name>   Import from celilo.computer registry`;

/**
 * Handle module import command
 *
 * Usage: celilo module import file <path> [--target <path>]
 *        celilo module import public-registry <name>
 *        celilo module import <path>  (alias for "file", kept for compatibility)
 */
export async function handleModuleImport(
  args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const subcommand = getArg(args, 0);

  if (!subcommand) {
    return { success: false, error: `Subcommand required.\n\n${USAGE}` };
  }

  if (subcommand === 'public-registry') {
    const moduleName = getArg(args, 1);
    if (!moduleName) {
      return { success: false, error: `Module name required.\n\n${USAGE}` };
    }
    return handlePublicRegistryImport(moduleName, flags);
  }

  // Resolve the source path: "file <path>" or bare "<path>" alias
  const sourcePath = subcommand === 'file' ? getArg(args, 1) : subcommand;

  if (!sourcePath) {
    return { success: false, error: `Path required.\n\n${USAGE}` };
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

async function handlePublicRegistryImport(
  name: string,
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const registryUrl = process.env.CELILO_REGISTRY_URL ?? 'https://celilo.computer';

  // Check registry index
  let indexData: Record<string, string>;
  try {
    const indexResp = await fetch(`${registryUrl}/index.json`);
    if (!indexResp.ok) {
      return {
        success: false,
        error: `Registry unreachable at ${registryUrl}: HTTP ${indexResp.status}`,
      };
    }
    indexData = (await indexResp.json()) as Record<string, string>;
  } catch (err) {
    return {
      success: false,
      error: `Failed to reach registry at ${registryUrl}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!indexData[name]) {
    const available = Object.keys(indexData).join(', ') || '(none)';
    return {
      success: false,
      error: `Module '${name}' not found in registry.\nAvailable: ${available}`,
    };
  }

  // Download the package
  const tmpPath = join(tmpdir(), `${name}-${Date.now()}.netapp`);
  try {
    const pkgResp = await fetch(`${registryUrl}/${name}.netapp`);
    if (!pkgResp.ok) {
      return {
        success: false,
        error: `Failed to download ${name}.netapp: HTTP ${pkgResp.status}`,
      };
    }
    const pkgData = await pkgResp.arrayBuffer();
    await Bun.write(tmpPath, pkgData);
  } catch (err) {
    return {
      success: false,
      error: `Download failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  try {
    const targetBasePath = getFlag(flags, 'target', getModuleStoragePath());
    const resolvedTargetBasePath = resolve(targetBasePath);

    // Registry-sourced packages use --skip-verify (no signature in registry tarballs)
    const importFlags = { ...flags, 'skip-verify': true };

    const db = getDb();
    const result = await importModule({
      sourcePath: tmpPath,
      targetBasePath: resolvedTargetBasePath,
      db,
      flags: importFlags,
    });

    if (!result.success) {
      return { success: false, error: result.error, details: result.details };
    }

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
  } finally {
    try {
      await unlink(tmpPath);
    } catch {}
  }
}
