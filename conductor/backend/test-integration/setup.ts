/**
 * Integration Test Setup
 *
 * Global setup and utilities for Vitest integration tests.
 * Provides common test database, fixtures, and assertions.
 */

import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { afterAll, beforeAll, expect } from 'vitest';
import { cleanupTestDatabase, setupTestDatabase } from '../src/test-utils/database';
import { loadTestValues } from '../src/test-utils/fixtures';

/**
 * Global test context
 *
 * Shared across all integration tests.
 */
interface TestContext {
  db: BunSQLiteDatabase | null;
}

export const testContext: TestContext = {
  db: null,
};

/**
 * Global setup - runs once before all tests
 */
beforeAll(async () => {
  // Create test database
  testContext.db = await setupTestDatabase();

  // Preload test values (optional, for faster tests)
  await loadTestValues();
});

/**
 * Global teardown - runs once after all tests
 */
afterAll(async () => {
  // Cleanup test database
  if (testContext.db) {
    await cleanupTestDatabase(testContext.db);
    testContext.db = null;
  }
});

/**
 * Get test database
 *
 * Returns the global test database instance.
 * Throws if called before setup.
 *
 * @returns Test database
 *
 * @example
 * ```typescript
 * import { getTestDb } from './setup';
 *
 * test('imports plugin', async () => {
 *   const db = getTestDb();
 *   const pluginId = await importTestPlugin('./test-fixtures/plugins/artifact-test', db);
 *   expect(pluginId).toBe('artifact-test');
 * });
 * ```
 */
export function getTestDb(): BunSQLiteDatabase {
  if (!testContext.db) {
    throw new Error('Test database not initialized. Ensure setup.ts is imported.');
  }
  return testContext.db;
}

/**
 * Custom matchers for integration tests
 */

/**
 * Assert plugin exists in database
 *
 * @example
 * ```typescript
 * await expect('artifact-test').toExistInDatabase(db);
 * ```
 */
export async function expectPluginExists(pluginId: string, db: BunSQLiteDatabase): Promise<void> {
  const { plugins } = await import('../src/db/schema');
  const { eq } = await import('drizzle-orm');

  const result = await db.select().from(plugins).where(eq(plugins.id, pluginId));

  expect(result.length).toBeGreaterThan(0);
  expect(result[0].id).toBe(pluginId);
}

/**
 * Assert plugin does not exist in database
 *
 * @example
 * ```typescript
 * await expectPluginNotExists('deleted-plugin', db);
 * ```
 */
export async function expectPluginNotExists(
  pluginId: string,
  db: BunSQLiteDatabase,
): Promise<void> {
  const { plugins } = await import('../src/db/schema');
  const { eq } = await import('drizzle-orm');

  const result = await db.select().from(plugins).where(eq(plugins.id, pluginId));

  expect(result).toHaveLength(0);
}

/**
 * Assert plugin has state
 *
 * @example
 * ```typescript
 * await expectPluginState('artifact-test', 'IMPORTED', db);
 * ```
 */
export async function expectPluginState(
  pluginId: string,
  expectedState: string,
  db: BunSQLiteDatabase,
): Promise<void> {
  const { plugins } = await import('../src/db/schema');
  const { eq } = await import('drizzle-orm');

  const result = await db
    .select({ state: plugins.state })
    .from(plugins)
    .where(eq(plugins.id, pluginId));

  expect(result.length).toBeGreaterThan(0);
  expect(result[0].state).toBe(expectedState);
}

/**
 * Assert file exists
 *
 * @example
 * ```typescript
 * expectFileExists('/path/to/file');
 * ```
 */
export function expectFileExists(filePath: string): void {
  const { existsSync } = require('node:fs');
  expect(existsSync(filePath)).toBe(true);
}

/**
 * Assert file does not exist
 *
 * @example
 * ```typescript
 * expectFileNotExists('/path/to/deleted/file');
 * ```
 */
export function expectFileNotExists(filePath: string): void {
  const { existsSync } = require('node:fs');
  expect(existsSync(filePath)).toBe(false);
}
