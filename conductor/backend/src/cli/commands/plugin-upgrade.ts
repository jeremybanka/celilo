/**
 * Plugin upgrade command
 *
 * Updates plugin code (manifest, scripts, templates) while preserving state
 * (configs, secrets, infrastructure, capabilities).
 *
 * Usage: conductor plugin upgrade <path>
 *
 * The plugin ID is read from the manifest at the given path.
 */

import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import { parse as parseYaml } from 'yaml';
import { registerPluginCapabilities } from '../../capabilities/registration';
import { getDb } from '../../db/client';
import { capabilities, plugins } from '../../db/schema';
import { PluginManifestSchema } from '../../manifest/schema';
import type { PluginManifest } from '../../manifest/schema';
import { log } from '../prompts';
import type { CommandResult } from '../types';

/**
 * Upgrade a single plugin from a source path
 */
async function upgradeOne(
  sourcePath: string,
  db: ReturnType<typeof getDb>,
): Promise<{ pluginId: string; success: boolean; error?: string }> {
  const importPath = resolve(process.cwd(), sourcePath);
  if (!existsSync(importPath)) {
    return { pluginId: sourcePath, success: false, error: `Source path not found: ${importPath}` };
  }

  const manifestPath = join(importPath, 'manifest.yml');
  if (!existsSync(manifestPath)) {
    return {
      pluginId: sourcePath,
      success: false,
      error: `No manifest.yml found at ${importPath}`,
    };
  }

  let newManifest: PluginManifest;
  try {
    const raw = readFileSync(manifestPath, 'utf-8');
    const parsed = parseYaml(raw);
    newManifest = PluginManifestSchema.parse(parsed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { pluginId: sourcePath, success: false, error: `Invalid manifest: ${msg}` };
  }

  const pluginId = newManifest.id;

  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
  if (!plugin) {
    return {
      pluginId,
      success: false,
      error: `Plugin '${pluginId}' is not installed. Use 'conductor plugin import ${sourcePath}' first.`,
    };
  }

  const oldManifest = plugin.manifestData as PluginManifest;
  log.info(`Upgrading ${pluginId}: v${oldManifest.version} → v${newManifest.version}`);

  // Copy new plugin files, preserving generated output and state
  const installedPath = plugin.sourcePath;
  const preserveDirs = new Set(['generated', 'screenshots', 'cookies.json']);

  const entries = readdirSync(importPath);
  for (const entry of entries) {
    if (preserveDirs.has(entry)) continue;
    const src = join(importPath, entry);
    const dest = join(installedPath, entry);
    cpSync(src, dest, { recursive: true, force: true });
  }

  // Update manifest in database
  db.update(plugins)
    .set({
      manifestData: newManifest as unknown as Record<string, unknown>,
      version: newManifest.version,
      name: newManifest.name,
    })
    .where(eq(plugins.id, pluginId))
    .run();

  // Re-register capabilities
  db.delete(capabilities).where(eq(capabilities.pluginId, pluginId)).run();

  if (newManifest.provides?.capabilities && newManifest.provides.capabilities.length > 0) {
    const regResult = await registerPluginCapabilities(pluginId, newManifest, db.$client);
    if (!regResult.success) {
      log.warn(`  ${pluginId}: capability re-registration warning: ${regResult.error}`);
    }
  }

  log.success(`Upgraded ${pluginId} (v${oldManifest.version} → v${newManifest.version})`);
  return { pluginId, success: true };
}

/**
 * Handle plugin upgrade command
 *
 * @param args - Command arguments: [path, path, ...]
 * @returns Command result
 */
export async function handlePluginUpgrade(args: string[]): Promise<CommandResult> {
  if (args.length === 0) {
    return {
      success: false,
      error:
        'At least one plugin path is required\n\nUsage: conductor plugin upgrade <path> [path...]',
    };
  }

  const db = getDb();
  const results: Array<{ pluginId: string; success: boolean; error?: string }> = [];

  for (const path of args) {
    const result = await upgradeOne(path, db);
    results.push(result);
  }

  const succeeded = results.filter((r) => r.success);
  const failed = results.filter((r) => !r.success);

  if (failed.length > 0) {
    const errors = failed.map((r) => `  ${r.pluginId}: ${r.error}`).join('\n');
    if (succeeded.length > 0) {
      const names = succeeded.map((r) => r.pluginId).join(', ');
      return {
        success: false,
        error: `Upgraded ${succeeded.length} plugin(s): ${names}\n\nFailed ${failed.length}:\n${errors}`,
      };
    }
    return { success: false, error: `Upgrade failed:\n${errors}` };
  }

  const names = succeeded.map((r) => r.pluginId).join(', ');
  return {
    success: true,
    message: `Successfully upgraded ${succeeded.length} plugin(s): ${names}`,
  };
}
