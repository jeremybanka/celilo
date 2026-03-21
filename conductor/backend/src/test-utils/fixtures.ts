/**
 * Fixture Test Utilities
 *
 * Provides functions for loading test fixtures and test data.
 * Centralizes fixture path resolution and test data loading.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

/**
 * Get fixture path
 *
 * Resolves path to fixture directory or file.
 * All fixtures are in ./test-fixtures/ directory.
 *
 * @param fixtureName - Fixture name (e.g., 'plugins/artifact-test')
 * @returns Absolute path to fixture
 *
 * @example
 * ```typescript
 * const pluginPath = getFixturePath('plugins/artifact-test');
 * // Returns: /absolute/path/to/conductor/backend/test-fixtures/plugins/artifact-test
 * ```
 */
export function getFixturePath(fixtureName: string): string {
  return join(process.cwd(), 'test-fixtures', fixtureName);
}

/**
 * Test values structure
 *
 * Mirrors test-values.yml structure.
 * Top-level keys: system, system_secrets, plugins
 * Plugin values can include config and secrets
 */
export interface TestValues {
  system?: Record<string, unknown>;
  system_secrets?: Record<string, unknown>;
  plugins?: Record<string, Record<string, unknown>>;
}

/**
 * Load test values from test-values.yml
 *
 * Loads test configuration and secrets from centralized test data file.
 * Use for integration tests that need realistic test data.
 *
 * @returns Test values object
 *
 * @example
 * ```typescript
 * const testValues = await loadTestValues();
 * const caddy = testValues.plugins?.caddy;
 * expect(caddy.config?.hostname).toBe('www');
 * ```
 */
export async function loadTestValues(): Promise<TestValues> {
  const testValuesPath = getFixturePath('test-values.yml');
  const content = await readFile(testValuesPath, 'utf-8');
  return parseYaml(content) as TestValues;
}

/**
 * Get plugin test configuration
 *
 * Retrieves configuration for specific plugin from test-values.yml.
 * Returns empty object if plugin not found.
 * Excludes 'secrets' key from returned config.
 *
 * @param pluginId - Plugin ID
 * @returns Plugin configuration
 *
 * @example
 * ```typescript
 * const config = await getPluginTestConfig('homebridge');
 * expect(config.vmid).toBe(2110);
 * ```
 */
export async function getPluginTestConfig(pluginId: string): Promise<Record<string, unknown>> {
  const testValues = await loadTestValues();
  const pluginData = testValues.plugins?.[pluginId];
  if (!pluginData) {
    return {};
  }

  // Return all data except 'secrets'
  const { secrets, ...config } = pluginData as Record<string, unknown> & {
    secrets?: unknown;
  };
  return config;
}

/**
 * Get plugin test secrets
 *
 * Retrieves secrets for specific plugin from test-values.yml.
 * Returns empty object if plugin not found or has no secrets.
 *
 * @param pluginId - Plugin ID
 * @returns Plugin secrets
 *
 * @example
 * ```typescript
 * const secrets = await getPluginTestSecrets('dns-external');
 * expect(secrets.knot_ddns_tsig_secret).toBeTruthy();
 * ```
 */
export async function getPluginTestSecrets(pluginId: string): Promise<Record<string, unknown>> {
  const testValues = await loadTestValues();
  const pluginData = testValues.plugins?.[pluginId];
  if (!pluginData) {
    return {};
  }

  const secrets = (pluginData as Record<string, unknown>).secrets;
  if (!secrets || typeof secrets !== 'object') {
    return {};
  }

  return secrets as Record<string, unknown>;
}

/**
 * Get system test configuration
 *
 * Retrieves system-wide configuration from test-values.yml.
 *
 * @returns System configuration
 *
 * @example
 * ```typescript
 * const config = await getSystemTestConfig();
 * expect(config.primary_domain).toBe('example.com');
 * ```
 */
export async function getSystemTestConfig(): Promise<Record<string, unknown>> {
  const testValues = await loadTestValues();
  return testValues.system ?? {};
}

/**
 * Get system test secrets
 *
 * Retrieves system-wide secrets from test-values.yml.
 *
 * @returns System secrets
 *
 * @example
 * ```typescript
 * const secrets = await getSystemTestSecrets();
 * // Note: Provider credentials are now per-service, not system-wide
 * expect(secrets).toBeDefined();
 * ```
 */
export async function getSystemTestSecrets(): Promise<Record<string, unknown>> {
  const testValues = await loadTestValues();
  return testValues.system_secrets ?? {};
}
