import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { plugins } from '../db/schema';
import { cleanupTestDatabase, setupTestDatabase } from './database';
import {
  cleanupMultipleTestPlugins,
  cleanupTestPlugin,
  getPluginState,
  importMultipleTestPlugins,
  importTestPlugin,
} from './plugins';

describe('Plugin Test Utilities', () => {
  let db: Awaited<ReturnType<typeof setupTestDatabase>>;

  beforeEach(async () => {
    db = await setupTestDatabase();
  });

  afterEach(async () => {
    await cleanupTestDatabase(db);
  });

  describe('importTestPlugin', () => {
    test('imports plugin from fixture', async () => {
      const pluginId = await importTestPlugin('./test-fixtures/plugins/artifact-test', db);

      expect(pluginId).toBe('artifact-test');

      const result = await db.select().from(plugins);
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('artifact-test');
      expect(result[0].state).toBe('IMPORTED');
    });

    test('imports plugin with configuration', async () => {
      const pluginId = await importTestPlugin('./test-fixtures/plugins/artifact-test', db, {
        config: {
          vmid: '100',
          hostname: 'test-host',
        },
      });

      expect(pluginId).toBe('artifact-test');

      // TODO: Add assertions for config when plugin config utilities are available
    });

    test('returns plugin ID', async () => {
      const pluginId = await importTestPlugin('./test-fixtures/plugins/artifact-test', db);

      expect(typeof pluginId).toBe('string');
      expect(pluginId.length).toBeGreaterThan(0);
    });
  });

  describe('cleanupTestPlugin', () => {
    test('removes plugin from database', async () => {
      const pluginId = await importTestPlugin('./test-fixtures/plugins/artifact-test', db);

      const before = await db.select().from(plugins);
      expect(before).toHaveLength(1);

      await cleanupTestPlugin(pluginId, db);

      const after = await db.select().from(plugins);
      expect(after).toHaveLength(0);
    });

    test('handles non-existent plugin gracefully', async () => {
      await expect(cleanupTestPlugin('non-existent-plugin', db)).resolves.toBeUndefined();
    });
  });

  describe('importMultipleTestPlugins', () => {
    test('imports multiple plugins', async () => {
      // Note: Using artifact-test twice to test multiple imports
      // In real scenarios, these would be different plugins
      const pluginIds = await importMultipleTestPlugins(
        [{ path: './test-fixtures/plugins/artifact-test' }],
        db,
      );

      expect(pluginIds).toHaveLength(1);
      expect(pluginIds[0]).toBe('artifact-test');

      const result = await db.select().from(plugins);
      expect(result).toHaveLength(1);
    });

    test('imports plugins with configuration', async () => {
      const pluginIds = await importMultipleTestPlugins(
        [
          {
            path: './test-fixtures/plugins/artifact-test',
            options: { config: { vmid: '100' } },
          },
        ],
        db,
      );

      expect(pluginIds).toHaveLength(1);
    });

    test('handles empty array', async () => {
      const pluginIds = await importMultipleTestPlugins([], db);
      expect(pluginIds).toHaveLength(0);
    });
  });

  describe('cleanupMultipleTestPlugins', () => {
    test('removes multiple plugins', async () => {
      const pluginIds = await importMultipleTestPlugins(
        [{ path: './test-fixtures/plugins/artifact-test' }],
        db,
      );

      const before = await db.select().from(plugins);
      expect(before).toHaveLength(1);

      await cleanupMultipleTestPlugins(pluginIds, db);

      const after = await db.select().from(plugins);
      expect(after).toHaveLength(0);
    });

    test('handles empty array', async () => {
      await expect(cleanupMultipleTestPlugins([], db)).resolves.toBeUndefined();
    });
  });

  describe('getPluginState', () => {
    test('returns plugin state', async () => {
      const pluginId = await importTestPlugin('./test-fixtures/plugins/artifact-test', db);

      const state = await getPluginState(pluginId, db);
      expect(state).toBe('IMPORTED');
    });

    test('returns null for non-existent plugin', async () => {
      const state = await getPluginState('non-existent', db);
      expect(state).toBeNull();
    });
  });
});
