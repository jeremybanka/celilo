/**
 * Plugin Test Utilities
 *
 * Provides functions for importing and cleaning up test plugins.
 * Simplifies integration test setup/teardown.
 */

import { eq } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { plugins } from '../db/schema';
import { importPlugin } from '../plugin/import';
import { setPluginConfigValue } from '../services/plugin-config';

/**
 * Options for importing test plugins
 */
export interface ImportTestPluginOptions {
  /**
   * Plugin configuration (key-value pairs)
   */
  config?: Record<string, string | number | boolean>;

  /**
   * Plugin secrets (will be encrypted)
   */
  secrets?: Record<string, string>;

  /**
   * Skip validation (useful for testing error cases)
   */
  skipValidation?: boolean;
}

/**
 * Import test plugin from fixtures
 *
 * Imports plugin, applies configuration, and validates.
 * Use for integration tests that need real plugins.
 *
 * @param pluginPath - Path to plugin directory
 * @param db - Test database
 * @param options - Import options
 * @returns Plugin ID
 *
 * @example
 * ```typescript
 * const pluginId = await importTestPlugin(
 *   './test-fixtures/plugins/artifact-test',
 *   db,
 *   {
 *     config: { vmid: '100', hostname: 'test' },
 *     secrets: { api_key: 'test-key' }
 *   }
 * );
 * await cleanupTestPlugin(pluginId, db);
 * ```
 */
export async function importTestPlugin(
  pluginPath: string,
  db: BunSQLiteDatabase,
  options: ImportTestPluginOptions = {},
): Promise<string> {
  // Import plugin
  const result = await importPlugin({ sourcePath: pluginPath, db });

  // Check if import was successful
  if (!result.success) {
    throw new Error(`Failed to import plugin: ${result.error}`);
  }

  // Apply configuration if provided
  if (options.config) {
    for (const [key, value] of Object.entries(options.config)) {
      await setPluginConfigValue(result.pluginId, key, String(value), db);
    }
  }

  // TODO: Apply secrets when secret management is implemented
  if (options.secrets) {
    // For now, secrets are not yet implemented
    // This will be added in Phase 1+
  }

  return result.pluginId;
}

/**
 * Clean up test plugin
 *
 * Deletes plugin and all related data (configs, capabilities, secrets).
 * Use in test cleanup to prevent state leakage.
 *
 * @param pluginId - Plugin ID to delete
 * @param db - Test database
 *
 * @example
 * ```typescript
 * const pluginId = await importTestPlugin('./test-fixtures/plugins/artifact-test', db);
 * // ... tests ...
 * await cleanupTestPlugin(pluginId, db);
 * ```
 */
export async function cleanupTestPlugin(pluginId: string, db: BunSQLiteDatabase): Promise<void> {
  await db.delete(plugins).where(eq(plugins.id, pluginId));
}

/**
 * Import multiple test plugins
 *
 * Imports multiple plugins in sequence.
 * Useful for tests that need multiple plugins.
 *
 * @param pluginSpecs - Array of plugin specs
 * @param db - Test database
 * @returns Array of plugin IDs
 *
 * @example
 * ```typescript
 * const [plugin1, plugin2] = await importMultipleTestPlugins([
 *   { path: './test-fixtures/plugins/artifact-test' },
 *   { path: './test-fixtures/plugins/caddy', config: { hostname: 'www' } }
 * ], db);
 * await cleanupMultipleTestPlugins([plugin1, plugin2], db);
 * ```
 */
export async function importMultipleTestPlugins(
  pluginSpecs: Array<{
    path: string;
    options?: ImportTestPluginOptions;
  }>,
  db: BunSQLiteDatabase,
): Promise<string[]> {
  const pluginIds: string[] = [];
  for (const spec of pluginSpecs) {
    const pluginId = await importTestPlugin(spec.path, db, spec.options);
    pluginIds.push(pluginId);
  }
  return pluginIds;
}

/**
 * Clean up multiple test plugins
 *
 * @param pluginIds - Array of plugin IDs to delete
 * @param db - Test database
 *
 * @example
 * ```typescript
 * const pluginIds = await importMultipleTestPlugins([...], db);
 * // ... tests ...
 * await cleanupMultipleTestPlugins(pluginIds, db);
 * ```
 */
export async function cleanupMultipleTestPlugins(
  pluginIds: string[],
  db: BunSQLiteDatabase,
): Promise<void> {
  for (const pluginId of pluginIds) {
    await cleanupTestPlugin(pluginId, db);
  }
}

/**
 * Get plugin state
 *
 * Retrieves current plugin state from database.
 * Useful for asserting state transitions in tests.
 *
 * @param pluginId - Plugin ID
 * @param db - Test database
 * @returns Plugin state or null if not found
 *
 * @example
 * ```typescript
 * const state = await getPluginState('artifact-test', db);
 * expect(state).toBe('IMPORTED');
 * ```
 */
export async function getPluginState(
  pluginId: string,
  db: BunSQLiteDatabase,
): Promise<string | null> {
  const result = await db
    .select({ state: plugins.state })
    .from(plugins)
    .where(eq(plugins.id, pluginId));

  return result.length > 0 ? result[0].state : null;
}
