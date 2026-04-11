/**
 * Module status and remove command tests
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('Module Status and Remove Commands', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  const modulePath = './test-fixtures/modules/artifact-test';
  const moduleId = 'artifact-test';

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

  describe('module status', () => {
    test('shows detailed module information', async () => {
      // Import a simple module
      const importResult = await cli.run(`module import ${modulePath}`);
      importResult.expectSuccess();

      // Run status command
      const statusResult = await cli.run(`module status ${moduleId}`);
      statusResult.expectSuccess();

      // Verify output contains key information
      expect(statusResult.stdout).toContain(`Module: ${moduleId}`);
      expect(statusResult.stdout).toContain('State: IMPORTED');
      expect(statusResult.stdout).toContain('Version:');
      expect(statusResult.stdout).toContain('Configuration:');
      expect(statusResult.stdout).toContain('Secrets:');
      expect(statusResult.stdout).toContain('Provides Capabilities:');
    });

    test('shows configuration values', async () => {
      // Import and configure module
      await cli.run(`module import ${modulePath}`);
      await cli.run(`module config set ${moduleId} hostname test-host`);
      await cli.run(`module config set ${moduleId} container_ip 192.168.1.100`);

      // Check status shows config
      const statusResult = await cli.run(`module status ${moduleId}`);
      statusResult.expectSuccess();
      expect(statusResult.stdout).toContain('hostname: test-host');
      expect(statusResult.stdout).toContain('container_ip: 192.168.1.100');
    });

    test('fails for non-existent module', async () => {
      const statusResult = await cli.run('module status non-existent');
      statusResult.expectFailure();
      expect(statusResult.stderr).toContain('Module not found: non-existent');
    });
  });

  describe('module remove with state validation', () => {
    test('allows removing module in IMPORTED state', async () => {
      // Import module
      await cli.run(`module import ${modulePath}`);

      // Should succeed
      const removeResult = await cli.run(`module remove ${moduleId}`);
      removeResult.expectSuccess();
      expect(removeResult.stdout).toContain(`Successfully removed module: ${moduleId}`);
    });

    test('removes module in INSTALLED state when no infrastructure exists', async () => {
      // Import module and set to INSTALLED state (simulate deployment without infra)
      await cli.run(`module import ${modulePath}`);

      process.env.CONDUCTOR_DB_PATH = ctx.dbPath;
      const { getDb } = await import('../../src/db/client');
      const { eq } = await import('drizzle-orm');
      const { modules } = await import('../../src/db/schema');
      const db = getDb();
      db.update(modules).set({ state: 'INSTALLED' }).where(eq(modules.id, moduleId)).run();

      // Should succeed (no infrastructure to destroy)
      const removeResult = await cli.run(`module remove ${moduleId}`);
      removeResult.expectSuccess();
      expect(removeResult.stdout).toContain(`Successfully removed module: ${moduleId}`);
    });

    test('removes module in DEPLOYING state when no infrastructure exists', async () => {
      await cli.run(`module import ${modulePath}`);

      process.env.CONDUCTOR_DB_PATH = ctx.dbPath;
      const { getDb } = await import('../../src/db/client');
      const { eq } = await import('drizzle-orm');
      const { modules } = await import('../../src/db/schema');
      const db = getDb();
      db.update(modules).set({ state: 'DEPLOYING' }).where(eq(modules.id, moduleId)).run();

      // Should succeed (no infrastructure to destroy)
      const removeResult = await cli.run(`module remove ${moduleId}`);
      removeResult.expectSuccess();
      expect(removeResult.stdout).toContain(`Successfully removed module: ${moduleId}`);
    });

    test('allows removing module in ERROR state', async () => {
      // Import module and set to ERROR state
      await cli.run(`module import ${modulePath}`);

      // Set environment variable to use test database before getting DB
      process.env.CONDUCTOR_DB_PATH = ctx.dbPath;

      // Manually set state to ERROR using SQL
      const { getDb } = await import('../../src/db/client');
      const { eq } = await import('drizzle-orm');
      const { modules } = await import('../../src/db/schema');
      const db = getDb();
      db.update(modules)
        .set({ state: 'ERROR', errorMessage: 'Test error' })
        .where(eq(modules.id, moduleId))
        .run();

      // Should succeed
      const removeResult = await cli.run(`module remove ${moduleId}`);
      removeResult.expectSuccess();
    });

    test('allows removing module in CONFIGURED state', async () => {
      // Import and configure module
      await cli.run(`module import ${modulePath}`);

      // Set environment variable to use test database before getting DB
      process.env.CONDUCTOR_DB_PATH = ctx.dbPath;

      // Manually set state to CONFIGURED using SQL
      const { getDb } = await import('../../src/db/client');
      const { eq } = await import('drizzle-orm');
      const { modules } = await import('../../src/db/schema');
      const db = getDb();
      db.update(modules).set({ state: 'CONFIGURED' }).where(eq(modules.id, moduleId)).run();

      // Should succeed
      const removeResult = await cli.run(`module remove ${moduleId}`);
      removeResult.expectSuccess();
    });
  });
});
