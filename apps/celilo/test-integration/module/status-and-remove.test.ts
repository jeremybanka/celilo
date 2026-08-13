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
      CELILO_DB_PATH: ctx.dbPath,
      CELILO_DATA_DIR: ctx.dataDir,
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
      await cli.run(`module config set ${moduleId} target_ip 192.168.1.100`);

      // Check status shows config
      const statusResult = await cli.run(`module status ${moduleId}`);
      statusResult.expectSuccess();
      expect(statusResult.stdout).toContain('hostname: test-host');
      expect(statusResult.stdout).toContain('target_ip: 192.168.1.100');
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

      process.env.CELILO_DB_PATH = ctx.dbPath;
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

      process.env.CELILO_DB_PATH = ctx.dbPath;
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
      process.env.CELILO_DB_PATH = ctx.dbPath;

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
      process.env.CELILO_DB_PATH = ctx.dbPath;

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

    test('blocks removal when another module requires a provided capability', async () => {
      process.env.CELILO_DB_PATH = ctx.dbPath;
      const { getDb } = await import('../../src/db/client');
      const { eq } = await import('drizzle-orm');
      const { modules: modulesTable, capabilities: capsTable } = await import(
        '../../src/db/schema'
      );
      const db = getDb();

      // Import both modules
      (await cli.run(`module import ${modulePath}`)).expectSuccess();
      (await cli.run('module import ./test-fixtures/modules/homebridge')).expectSuccess();

      // Manually register artifact-test as providing a capability
      db.insert(capsTable)
        .values({ moduleId: moduleId, capabilityName: 'dns_internal', version: '1.0.0', data: {} })
        .run();

      // Manually update homebridge's manifest to require that capability
      const hb = db.select().from(modulesTable).where(eq(modulesTable.id, 'homebridge')).get();
      if (hb) {
        const manifest = hb.manifestData as Record<string, unknown>;
        db.update(modulesTable)
          .set({
            manifestData: {
              ...manifest,
              requires: { capabilities: [{ name: 'dns_internal', version: '1.0.0' }] },
            },
          })
          .where(eq(modulesTable.id, 'homebridge'))
          .run();
      }

      // The dependent must be DEPLOYED to block. The guard counts only
      // INSTALLED modules (spec: "another installed module"), because an
      // imported-but-never-deployed module has not resolved the capability and
      // cannot be orphaned by the provider going away — and, critically,
      // `pause --cascade` cannot act on it, so counting it would produce a
      // refusal the operator has no way to clear.
      db.update(modulesTable)
        .set({ state: 'INSTALLED' })
        .where(eq(modulesTable.id, 'homebridge'))
        .run();

      // Attempting to remove the provider should fail
      const removeResult = await cli.run(`module remove ${moduleId}`);
      removeResult.expectFailure();
      expect(removeResult.stderr).toContain('homebridge');
    });

    test('does NOT block removal when the dependent was never deployed', async () => {
      // The inverse of the case above, and the reason the guard is
      // installed-only: an IMPORTED dependent is not bound to the provider, and
      // pause cannot quiesce it. If it blocked, `pause --cascade` would skip it
      // (nothing to quiesce) and the removal would still refuse, naming a
      // module no command in the sequence can affect — a dead end.
      process.env.CELILO_DB_PATH = ctx.dbPath;
      const { getDb } = await import('../../src/db/client');
      const { eq } = await import('drizzle-orm');
      const { modules: modulesTable, capabilities: capsTable } = await import(
        '../../src/db/schema'
      );
      const db = getDb();

      (await cli.run(`module import ${modulePath}`)).expectSuccess();
      (await cli.run('module import ./test-fixtures/modules/homebridge')).expectSuccess();

      db.insert(capsTable)
        .values({ moduleId: moduleId, capabilityName: 'dns_internal', version: '1.0.0', data: {} })
        .run();

      const hb = db.select().from(modulesTable).where(eq(modulesTable.id, 'homebridge')).get();
      if (hb) {
        const manifest = hb.manifestData as Record<string, unknown>;
        db.update(modulesTable)
          .set({
            manifestData: {
              ...manifest,
              requires: { capabilities: [{ name: 'dns_internal', version: '1.0.0' }] },
            },
          })
          .where(eq(modulesTable.id, 'homebridge'))
          .run();
      }
      // homebridge stays IMPORTED — deliberately not promoted to INSTALLED.

      const removeResult = await cli.run(`module remove ${moduleId}`);
      expect(removeResult.stderr).not.toContain('homebridge');
    });

    test('allows removal of capability provider once dependent is removed first', async () => {
      process.env.CELILO_DB_PATH = ctx.dbPath;
      const { getDb } = await import('../../src/db/client');
      const { eq } = await import('drizzle-orm');
      const { modules: modulesTable, capabilities: capsTable } = await import(
        '../../src/db/schema'
      );
      const db = getDb();

      (await cli.run(`module import ${modulePath}`)).expectSuccess();
      (await cli.run('module import ./test-fixtures/modules/homebridge')).expectSuccess();

      db.insert(capsTable)
        .values({ moduleId: moduleId, capabilityName: 'dns_internal', version: '1.0.0', data: {} })
        .run();
      const hb = db.select().from(modulesTable).where(eq(modulesTable.id, 'homebridge')).get();
      if (hb) {
        const manifest = hb.manifestData as Record<string, unknown>;
        db.update(modulesTable)
          .set({
            manifestData: {
              ...manifest,
              requires: { capabilities: [{ name: 'dns_internal', version: '1.0.0' }] },
            },
          })
          .where(eq(modulesTable.id, 'homebridge'))
          .run();
      }

      // Remove dependent first
      (await cli.run('module remove homebridge')).expectSuccess();

      // Now the provider can be removed
      (await cli.run(`module remove ${moduleId}`)).expectSuccess();
    });
  });
});
