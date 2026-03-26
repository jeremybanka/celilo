/**
 * Plugin upgrade command
 *
 * Updates plugin code (manifest, scripts, templates) while preserving state
 * (configs, secrets, infrastructure, capabilities).
 *
 * Usage: conductor plugin upgrade <id> [path]
 *
 * If path is omitted, re-imports from the original source path.
 */

import { cpSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
 * @param args - Command arguments: [plugin-id, optional-source-path]
 * @returns Command result
 */
export async function handlePluginUpgrade(args: string[]): Promise<CommandResult> {
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor plugin upgrade <id> [source-path]`,
    };
  }

  const pluginId = getArg(args, 0);
  if (!pluginId) {
    return { success: false, error: 'Plugin ID is required' };
  }

  const db = getDb();

  // Check plugin exists
  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
  if (!plugin) {
    return { success: false, error: `Plugin not found: ${pluginId}` };
  }

  // Determine source path
  const sourcePath = getArg(args, 1);
  let importPath: string;

  if (sourcePath) {
    // Explicit path provided
    const resolved = join(process.cwd(), sourcePath);
    if (!existsSync(resolved)) {
      return { success: false, error: `Source path not found: ${resolved}` };
    }
    importPath = resolved;
  } else {
    // Find the plugin in the standard plugins directory
    // Try common locations relative to the conductor directory
    const candidates = [
      join(process.cwd(), 'plugins', pluginId),
      join(process.cwd(), 'conductor', 'plugins', pluginId),
    ];
    const found = candidates.find((p) => existsSync(join(p, 'manifest.yml')));
    if (!found) {
      return {
        success: false,
        error: `Could not find source for plugin '${pluginId}'.\nSpecify the path: conductor plugin upgrade ${pluginId} <path>`,
      };
    }
    importPath = found;
  }

  // Read and validate new manifest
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

  // Verify plugin ID matches
  if (newManifest.id !== pluginId) {
    return {
      success: false,
      error: `Manifest ID '${newManifest.id}' does not match plugin '${pluginId}'`,
    };
  }

  const oldManifest = plugin.manifestData as PluginManifest;
  log.info(`Upgrading ${pluginId}: v${oldManifest.version} → v${newManifest.version}`);

  // Copy new plugin files to installed location, preserving generated/ and screenshots/
  const installedPath = plugin.sourcePath;
  const preserveDirs = ['generated', 'screenshots', 'cookies.json'];

  // Copy source files (overwrite everything except preserved dirs)
  const entries = readDirEntries(importPath);
  for (const entry of entries) {
    if (preserveDirs.some((d) => entry === d)) continue;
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
  // First, remove old capability registrations
  db.delete(capabilities).where(eq(capabilities.pluginId, pluginId)).run();

  // Re-register with new manifest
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

/**
 * Read directory entries (top-level only)
 */
function readDirEntries(dir: string): string[] {
  const { readdirSync } = require('node:fs');
  return readdirSync(dir) as string[];
}
