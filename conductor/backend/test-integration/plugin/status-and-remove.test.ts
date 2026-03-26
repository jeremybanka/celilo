/**
 * Plugin status and remove command tests
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('Plugin Status and Remove Commands', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  const pluginPath = './test-fixtures/plugins/artifact-test';
  const pluginId = 'artifact-test';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
    cli = await CLIContext.create('src/cli/index.ts', {
      CONDUCTOR_DB_PATH: ctx.dbPath,
      CONDUCTOR_DATA_DIR: ctx.dataDir,
    });
  });

  afterEach(async () => {
    await cli.dispose();
    await ctx.cleanup();
  });

  describe('plugin status', () => {
    test('shows detailed plugin information', async () => {
      // Import a simple plugin
      const importResult = await cli.run(`plugin import ${pluginPath}`);
      importResult.expectSuccess();

      // Run status command
      const statusResult = await cli.run(`plugin status ${pluginId}`);
      statusResult.expectSuccess();

      // Verify output contains key information
      expect(statusResult.stdout).toContain(`Plugin: ${pluginId}`);
      expect(statusResult.stdout).toContain('State: IMPORTED');
      expect(statusResult.stdout).toContain('Version:');
      expect(statusResult.stdout).toContain('Configuration:');
      expect(statusResult.stdout).toContain('Secrets:');
      expect(statusResult.stdout).toContain('Provides Capabilities:');
    });

    test('shows configuration values', async () => {
      // Import and configure plugin
      await cli.run(`plugin import ${pluginPath}`);
      await cli.run(`plugin config set ${pluginId} hostname test-host`);
      await cli.run(`plugin config set ${pluginId} container_ip 192.168.1.100`);

      // Check status shows config
      const statusResult = await cli.run(`plugin status ${pluginId}`);
      statusResult.expectSuccess();
      expect(statusResult.stdout).toContain('hostname: test-host');
      expect(statusResult.stdout).toContain('container_ip: 192.168.1.100');
    });

    test('fails for non-existent plugin', async () => {
      const statusResult = await cli.run('plugin status non-existent');
      statusResult.expectFailure();
      expect(statusResult.stderr).toContain('Plugin not found: non-existent');
    });
  });

  describe('plugin remove with state validation', () => {
    test('allows removing plugin in IMPORTED state', async () => {
      // Import plugin
      await cli.run(`plugin import ${pluginPath}`);

      // Should succeed
      const removeResult = await cli.run(`plugin remove ${pluginId}`);
      removeResult.expectSuccess();
      expect(removeResult.stdout).toContain(`Successfully removed plugin: ${pluginId}`);
    });

    test('removes plugin in INSTALLED state when no infrastructure exists', async () => {
      // Import plugin and set to INSTALLED state (simulate deployment without infra)
      await cli.run(`plugin import ${pluginPath}`);

      process.env.CONDUCTOR_DB_PATH = ctx.dbPath;
      const { getDb } = await import('../../src/db/client');
      const { eq } = await import('drizzle-orm');
      const { plugins } = await import('../../src/db/schema');
      const db = getDb();
      db.update(plugins).set({ state: 'INSTALLED' }).where(eq(plugins.id, pluginId)).run();

      // Should succeed (no infrastructure to destroy)
      const removeResult = await cli.run(`plugin remove ${pluginId}`);
      removeResult.expectSuccess();
      expect(removeResult.stdout).toContain(`Successfully removed plugin: ${pluginId}`);
    });

    test('removes plugin in DEPLOYING state when no infrastructure exists', async () => {
      await cli.run(`plugin import ${pluginPath}`);

      process.env.CONDUCTOR_DB_PATH = ctx.dbPath;
      const { getDb } = await import('../../src/db/client');
      const { eq } = await import('drizzle-orm');
      const { plugins } = await import('../../src/db/schema');
      const db = getDb();
      db.update(plugins).set({ state: 'DEPLOYING' }).where(eq(plugins.id, pluginId)).run();

      // Should succeed (no infrastructure to destroy)
      const removeResult = await cli.run(`plugin remove ${pluginId}`);
      removeResult.expectSuccess();
      expect(removeResult.stdout).toContain(`Successfully removed plugin: ${pluginId}`);
    });

    test('allows removing plugin in ERROR state', async () => {
      // Import plugin and set to ERROR state
      await cli.run(`plugin import ${pluginPath}`);

      // Set environment variable to use test database before getting DB
      process.env.CONDUCTOR_DB_PATH = ctx.dbPath;

      // Manually set state to ERROR using SQL
      const { getDb } = await import('../../src/db/client');
      const { eq } = await import('drizzle-orm');
      const { plugins } = await import('../../src/db/schema');
      const db = getDb();
      db.update(plugins)
        .set({ state: 'ERROR', errorMessage: 'Test error' })
        .where(eq(plugins.id, pluginId))
        .run();

      // Should succeed
      const removeResult = await cli.run(`plugin remove ${pluginId}`);
      removeResult.expectSuccess();
    });

    test('allows removing plugin in CONFIGURED state', async () => {
      // Import and configure plugin
      await cli.run(`plugin import ${pluginPath}`);

      // Set environment variable to use test database before getting DB
      process.env.CONDUCTOR_DB_PATH = ctx.dbPath;

      // Manually set state to CONFIGURED using SQL
      const { getDb } = await import('../../src/db/client');
      const { eq } = await import('drizzle-orm');
      const { plugins } = await import('../../src/db/schema');
      const db = getDb();
      db.update(plugins).set({ state: 'CONFIGURED' }).where(eq(plugins.id, pluginId)).run();

      // Should succeed
      const removeResult = await cli.run(`plugin remove ${pluginId}`);
      removeResult.expectSuccess();
    });
  });
});
