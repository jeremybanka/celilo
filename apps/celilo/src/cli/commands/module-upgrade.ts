/**
 * Module update command
 *
 * Updates module code (manifest, scripts, templates) while preserving state
 * (configs, secrets, infrastructure, capabilities).
 *
 * Usage: celilo module update <path>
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

type UpgradeOutcome =
  | { status: 'success'; moduleId: string }
  | { status: 'failed'; moduleId: string; error: string }
  // `skipped` means the path expanded from a glob but isn't an
  // upgradable target — either no manifest at all (probably a non-
  // module sibling like `modules/archive/`) or a real module that
  // isn't installed in this celilo. Treated as a soft pass so
  // `celilo module update modules/*` does what users expect.
  | { status: 'skipped'; moduleId: string; reason: string };

/**
 * Upgrade a single module from a source path
 */
async function upgradeOne(
  sourcePath: string,
  db: ReturnType<typeof getDb>,
  flags: Record<string, string | boolean> = {},
): Promise<UpgradeOutcome> {
  const originalCwd = process.env.CELILO_ORIGINAL_CWD || process.cwd();
  const importPath = resolve(originalCwd, sourcePath);
  if (!existsSync(importPath)) {
    return {
      status: 'failed',
      moduleId: sourcePath,
      error: `Source path not found: ${importPath}`,
    };
  }

  // Handle .netapp packages: extract to temp dir
  let actualPath = importPath;
  let tempDir: string | null = null;

  if (importPath.endsWith('.netapp')) {
    const extractResult = await extractPackage(importPath);
    if (!extractResult.success || !extractResult.tempDir) {
      return {
        status: 'failed',
        moduleId: sourcePath,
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
          status: 'failed',
          moduleId: sourcePath,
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
    // No manifest means the path isn't a module directory at all —
    // a likely outcome of `module update modules/*` matching a
    // non-module sibling. Skip silently rather than fail the batch.
    return {
      status: 'skipped',
      moduleId: sourcePath,
      reason: 'not a module directory (no manifest.yml)',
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
    return { status: 'failed', moduleId: sourcePath, error: `Invalid manifest: ${msg}` };
  }

  const moduleId = newManifest.id;

  const module = db.select().from(modules).where(eq(modules.id, moduleId)).get();
  if (!module) {
    if (tempDir) await cleanupTempDir(tempDir);
    // Module isn't installed in this celilo. Don't fail the batch —
    // `module update modules/*` should keep going for everything
    // that IS installed. Caller surfaces the skip count so the user
    // sees what was passed over.
    return {
      status: 'skipped',
      moduleId,
      reason: `not installed (run 'celilo module import ${sourcePath}' to add)`,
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
  return { status: 'success', moduleId };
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
      error: 'At least one module path is required\n\nUsage: celilo module update <path> [path...]',
    };
  }

  const db = getDb();
  const results: UpgradeOutcome[] = [];

  for (const path of args) {
    const result = await upgradeOne(path, db, flags);
    results.push(result);
  }

  const succeeded = results.filter(
    (r): r is Extract<UpgradeOutcome, { status: 'success' }> => r.status === 'success',
  );
  const failed = results.filter(
    (r): r is Extract<UpgradeOutcome, { status: 'failed' }> => r.status === 'failed',
  );
  const skipped = results.filter(
    (r): r is Extract<UpgradeOutcome, { status: 'skipped' }> => r.status === 'skipped',
  );

  // Skips that fall under a wildcard expansion (e.g. modules/* picking
  // up `modules/archive/`) shouldn't even be mentioned — they're not
  // signal. Skips for "module not installed" ARE signal because the
  // user explicitly named the path; surface those.
  const meaningfulSkips = skipped.filter((r) => !r.reason.startsWith('not a module directory'));

  if (failed.length > 0) {
    const errors = failed.map((r) => `  ${r.moduleId}: ${r.error}`).join('\n');
    const parts: string[] = [];
    if (succeeded.length > 0) {
      parts.push(
        `Upgraded ${succeeded.length} module(s): ${succeeded.map((r) => r.moduleId).join(', ')}`,
      );
    }
    if (meaningfulSkips.length > 0) {
      const skipLines = meaningfulSkips.map((r) => `  ${r.moduleId}: ${r.reason}`).join('\n');
      parts.push(`Skipped ${meaningfulSkips.length}:\n${skipLines}`);
    }
    parts.push(`Failed ${failed.length}:\n${errors}`);
    return { success: false, error: parts.join('\n\n') };
  }

  const lines: string[] = [];
  if (succeeded.length > 0) {
    lines.push(
      `Updated ${succeeded.length} module(s): ${succeeded.map((r) => r.moduleId).join(', ')}`,
    );
  }
  if (meaningfulSkips.length > 0) {
    const skipLines = meaningfulSkips.map((r) => `  ${r.moduleId}: ${r.reason}`).join('\n');
    lines.push(`Skipped ${meaningfulSkips.length}:\n${skipLines}`);
  }
  if (lines.length === 0) {
    // Every arg was a non-module sibling — odd but not a failure.
    lines.push(
      `No modules to update (${results.length} path(s) skipped — none had a manifest.yml)`,
    );
  }
  return { success: true, message: lines.join('\n\n') };
}
