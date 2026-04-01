/**
 * Module upgrade command
 *
 * Updates module code (manifest, scripts, templates) while preserving state
 * (configs, secrets, infrastructure, capabilities).
 *
 * Usage: conductor module upgrade <path>
 *
 * The module ID is read from the manifest at the given path.
 */

import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import { parse as parseYaml } from 'yaml';
import { registerModuleCapabilities } from '../../capabilities/registration';
import { getDb } from '../../db/client';
import { capabilities, modules } from '../../db/schema';
import { ModuleManifestSchema } from '../../manifest/schema';
import type { ModuleManifest } from '../../manifest/schema';
import { cleanupTempDir, extractPackage } from '../../module/packaging/extract';
import { log } from '../prompts';
import type { CommandResult } from '../types';

/**
 * Upgrade a single module from a source path
 */
async function upgradeOne(
  sourcePath: string,
  db: ReturnType<typeof getDb>,
  flags: Record<string, string | boolean> = {},
): Promise<{ moduleId: string; success: boolean; error?: string }> {
  const originalCwd = process.env.CONDUCTOR_ORIGINAL_CWD || process.cwd();
  const importPath = resolve(originalCwd, sourcePath);
  if (!existsSync(importPath)) {
    return { moduleId: sourcePath, success: false, error: `Source path not found: ${importPath}` };
  }

  // Handle .netapp packages: extract to temp dir
  let actualPath = importPath;
  let tempDir: string | null = null;

  if (importPath.endsWith('.netapp')) {
    const extractResult = await extractPackage(importPath);
    if (!extractResult.success || !extractResult.tempDir) {
      return {
        moduleId: sourcePath,
        success: false,
        error: extractResult.error || 'Failed to extract package',
      };
    }
    tempDir = extractResult.tempDir;
    actualPath = tempDir;

    // Skip signature verification if --skip-verify
    if (flags['skip-verify'] !== true) {
      const { verifyPackageIntegrity } = await import('../../module/packaging/extract');
      const verifyResult = await verifyPackageIntegrity(tempDir);
      if (!verifyResult.success) {
        await cleanupTempDir(tempDir);
        return {
          moduleId: sourcePath,
          success: false,
          error: verifyResult.error || 'Package verification failed',
        };
      }
    } else {
      log.warn('Skipping package signature verification (--skip-verify)');
    }
  }

  const manifestPath = join(actualPath, 'manifest.yml');
  if (!existsSync(manifestPath)) {
    if (tempDir) await cleanupTempDir(tempDir);
    return {
      moduleId: sourcePath,
      success: false,
      error: `No manifest.yml found at ${actualPath}`,
    };
  }

  let newManifest: ModuleManifest;
  try {
    const raw = readFileSync(manifestPath, 'utf-8');
    const parsed = parseYaml(raw);
    newManifest = ModuleManifestSchema.parse(parsed);
  } catch (err) {
    if (tempDir) await cleanupTempDir(tempDir);
    const msg = err instanceof Error ? err.message : String(err);
    return { moduleId: sourcePath, success: false, error: `Invalid manifest: ${msg}` };
  }

  const moduleId = newManifest.id;

  const module = db.select().from(modules).where(eq(modules.id, moduleId)).get();
  if (!module) {
    return {
      moduleId,
      success: false,
      error: `Module '${moduleId}' is not installed. Use 'conductor module import ${sourcePath}' first.`,
    };
  }

  const oldManifest = module.manifestData as ModuleManifest;
  log.info(`Upgrading ${moduleId}: v${oldManifest.version} → v${newManifest.version}`);

  // Copy new module files, preserving generated output and state
  const installedPath = module.sourcePath;
  const preserveDirs = new Set(['generated', 'screenshots', 'cookies.json']);

  const skipDirs = new Set(['.git', 'node_modules', '.next', '.cache']);
  const entries = readdirSync(actualPath);
  for (const entry of entries) {
    if (preserveDirs.has(entry) || skipDirs.has(entry)) continue;
    const src = join(actualPath, entry);
    const dest = join(installedPath, entry);
    cpSync(src, dest, { recursive: true, force: true });
  }

  // Clean up temp dir if we extracted a .netapp
  if (tempDir) await cleanupTempDir(tempDir);

  // Update manifest in database
  db.update(modules)
    .set({
      manifestData: newManifest as unknown as Record<string, unknown>,
      version: newManifest.version,
      name: newManifest.name,
    })
    .where(eq(modules.id, moduleId))
    .run();

  // Re-register capabilities
  db.delete(capabilities).where(eq(capabilities.moduleId, moduleId)).run();

  if (newManifest.provides?.capabilities && newManifest.provides.capabilities.length > 0) {
    const regResult = await registerModuleCapabilities(moduleId, newManifest, db.$client);
    if (!regResult.success) {
      log.warn(`  ${moduleId}: capability re-registration warning: ${regResult.error}`);
    }
  }

  log.success(`Upgraded ${moduleId} (v${oldManifest.version} → v${newManifest.version})`);
  return { moduleId, success: true };
}

/**
 * Handle module upgrade command
 *
 * @param args - Command arguments: [path, path, ...]
 * @returns Command result
 */
export async function handleModuleUpgrade(
  args: string[],
  flags: Record<string, string | boolean> = {},
): Promise<CommandResult> {
  if (args.length === 0) {
    return {
      success: false,
      error:
        'At least one module path is required\n\nUsage: conductor module upgrade <path> [path...]',
    };
  }

  const db = getDb();
  const results: Array<{ moduleId: string; success: boolean; error?: string }> = [];

  for (const path of args) {
    const result = await upgradeOne(path, db, flags);
    results.push(result);
  }

  const succeeded = results.filter((r) => r.success);
  const failed = results.filter((r) => !r.success);

  if (failed.length > 0) {
    const errors = failed.map((r) => `  ${r.moduleId}: ${r.error}`).join('\n');
    if (succeeded.length > 0) {
      const names = succeeded.map((r) => r.moduleId).join(', ');
      return {
        success: false,
        error: `Upgraded ${succeeded.length} module(s): ${names}\n\nFailed ${failed.length}:\n${errors}`,
      };
    }
    return { success: false, error: `Upgrade failed:\n${errors}` };
  }

  const names = succeeded.map((r) => r.moduleId).join(', ');
  return {
    success: true,
    message: `Successfully upgraded ${succeeded.length} module(s): ${names}`,
  };
}
