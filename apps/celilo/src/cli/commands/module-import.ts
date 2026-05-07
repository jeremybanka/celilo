/**
 * Module import command
 */

import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getModuleStoragePath, shortenPath } from '../../config/paths';
import { getDb } from '../../db/client';
import { importModule } from '../../module/import';
import { RegistryClient } from '../../registry/client';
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
  const registryUrl = getFlag(flags, 'registry', '');
  const client = new RegistryClient(registryUrl || undefined);

  // Look up module in the sparse index
  let entries: Awaited<ReturnType<typeof client.getIndex>>;
  try {
    entries = await client.getIndex(name);
  } catch (err) {
    return {
      success: false,
      error: `Failed to reach registry: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (entries.length === 0) {
    return { success: false, error: `Module '${name}' not found in registry` };
  }

  const latest = client.latestVersion(entries);
  if (!latest) {
    return { success: false, error: `All versions of '${name}' are yanked` };
  }

  // Download the .netapp
  const tmpPath = join(tmpdir(), `${name}-${latest.vers}-${Date.now()}.netapp`);
  try {
    const pkgData = await client.download(name, latest.vers);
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

    // Type-generation is a developer-mode aid for module AUTHORS editing
    // hook scripts in the source tree. Registry installs are black-box
    // dependencies — the operator isn't editing them — so skipping the
    // type-gen pass saves the work and keeps the install output clean.
    return {
      success: true,
      message: `Imported ${result.moduleId}@${latest.vers}\nFiles: ${shortenPath(result.targetPath)}`,
      data: {
        moduleId: result.moduleId,
        version: latest.vers,
        targetPath: result.targetPath,
      },
    };
  } finally {
    try {
      await unlink(tmpPath);
    } catch {}
  }
}

export { handlePublicRegistryImport };
