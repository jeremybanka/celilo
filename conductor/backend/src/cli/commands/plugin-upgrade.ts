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
import { getArg, validateRequiredArgs } from '../parser';
import { log } from '../prompts';
import type { CommandResult } from '../types';

/**
 * Handle plugin upgrade command
 *
 * @param args - Command arguments: [source-path]
 * @returns Command result
 */
export async function handlePluginUpgrade(args: string[]): Promise<CommandResult> {
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor plugin upgrade <path>`,
    };
  }

  const sourcePath = getArg(args, 0);
  if (!sourcePath) {
    return { success: false, error: 'Source path is required' };
  }

  const importPath = resolve(process.cwd(), sourcePath);
  if (!existsSync(importPath)) {
    return { success: false, error: `Source path not found: ${importPath}` };
  }

  // Read and validate manifest to get plugin ID
  const manifestPath = join(importPath, 'manifest.yml');
  if (!existsSync(manifestPath)) {
    return { success: false, error: `No manifest.yml found at ${importPath}` };
  }

  let newManifest: PluginManifest;
  try {
    const raw = readFileSync(manifestPath, 'utf-8');
    const parsed = parseYaml(raw);
    newManifest = PluginManifestSchema.parse(parsed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { success: false, error: `Invalid manifest: ${msg}` };
  }

  const pluginId = newManifest.id;
  const db = getDb();

  // Check plugin exists
  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
  if (!plugin) {
    return {
      success: false,
      error: `Plugin '${pluginId}' is not installed. Use 'conductor plugin import ${sourcePath}' to install it first.`,
    };
  }

  const oldManifest = plugin.manifestData as PluginManifest;
  log.info(`Upgrading ${pluginId}: v${oldManifest.version} → v${newManifest.version}`);

  // Copy new plugin files to installed location, preserving generated/ and screenshots/
  const installedPath = plugin.sourcePath;
  const preserveDirs = new Set(['generated', 'screenshots', 'cookies.json']);

  const entries = readdirSync(importPath);
  for (const entry of entries) {
    if (preserveDirs.has(entry)) continue;
    const src = join(importPath, entry);
    const dest = join(installedPath, entry);
    cpSync(src, dest, { recursive: true, force: true });
  }

  log.info('Plugin files updated');

  // Update manifest in database
  db.update(plugins)
    .set({
      manifestData: newManifest as unknown as Record<string, unknown>,
      version: newManifest.version,
      name: newManifest.name,
    })
    .where(eq(plugins.id, pluginId))
    .run();

  log.info('Database manifest updated');

  // Re-register capabilities (may have changed)
  db.delete(capabilities).where(eq(capabilities.pluginId, pluginId)).run();

  if (newManifest.provides?.capabilities && newManifest.provides.capabilities.length > 0) {
    const regResult = await registerPluginCapabilities(pluginId, newManifest, db.$client);
    if (!regResult.success) {
      log.warn(`Capability re-registration warning: ${regResult.error}`);
    } else {
      const capNames = newManifest.provides.capabilities.map((c) => c.name);
      log.info(`Capabilities re-registered: ${capNames.join(', ')}`);
    }
  }

  return {
    success: true,
    message: `Successfully upgraded plugin: ${pluginId} (v${oldManifest.version} → v${newManifest.version})`,
  };
}
