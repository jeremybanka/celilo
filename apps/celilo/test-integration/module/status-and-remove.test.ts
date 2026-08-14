/**
 * Module status and remove command tests
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

/**
 * One line of `module status`, with clack's `│  ` gutter and ANSI colour
 * stripped. Matching the raw line silently matches nothing (CLAUDE.md), which
 * reads as "the section is missing" rather than "the assertion is wrong".
 */
function policyLine(stdout: string, label: string): string | undefined {
  return stdout
    .split('\n')
    .map((line) => line.replace(/\x1b\[[0-9;]*m/g, '').replace(/^[\s│|]+/, ''))
    .find((line) => line.startsWith(`${label}:`));
}

describe('Module Status and Remove Commands', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  const modulePath = './test-fixtures/modules/artifact-test';
  const moduleId = 'artifact-test';
  const backupModulePath = './test-fixtures/modules/backup-policy-test';
  const backupModuleId = 'backup-policy-test';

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

    test('shows the manifest as the source when nobody has overridden', async () => {
      await cli.run(`module import ${backupModulePath}`);

      const statusResult = await cli.run(`module status ${backupModuleId}`);
      statusResult.expectSuccess();

      const policy = policyLine(statusResult.stdout, 'backup cadence');
      expect(policy).toBe('backup cadence: daily (from the manifest)');
    });

    test("shows the operator's override alongside what the manifest suggested", async () => {
      await cli.run(`module import ${backupModulePath}`);
      (await cli.run(`module config set ${backupModuleId} backup_schedule 6h`)).expectSuccess();

      const statusResult = await cli.run(`module status ${backupModuleId}`);
      statusResult.expectSuccess();

      // Both halves: the stored value alone would not say what it was changed
      // FROM, and the effective value alone would not say who chose it.
      const policy = policyLine(statusResult.stdout, 'backup cadence');
      expect(policy).toBe('backup cadence: 6h (operator override; manifest suggests daily)');
    });

    test('unsetting the override returns the module to its manifest', async () => {
      await cli.run(`module import ${backupModulePath}`);
      await cli.run(`module config set ${backupModuleId} backup_schedule 6h`);
      (await cli.run(`module config unset ${backupModuleId} backup_schedule`)).expectSuccess();

      const statusResult = await cli.run(`module status ${backupModuleId}`);
      expect(policyLine(statusResult.stdout, 'backup cadence')).toBe(
        'backup cadence: daily (from the manifest)',
      );
    });

    test('retention with no policy from either source says every backup is kept', async () => {
      await cli.run(`module import ${backupModulePath}`);

      const statusResult = await cli.run(`module status ${backupModuleId}`);
      expect(policyLine(statusResult.stdout, 'backup retention')).toBe(
        'backup retention: none — every backup is kept',
      );
    });

    test('setting one retention dimension leaves the other unbounded', async () => {
      // The data-loss trap: this module's manifest declares no retention, so
      // arming a copy count must not also arm an age bound nobody asked for.
      await cli.run(`module import ${backupModulePath}`);
      (
        await cli.run(`module config set ${backupModuleId} backup_retention_count 3`)
      ).expectSuccess();

      const statusResult = await cli.run(`module status ${backupModuleId}`);
      const line = policyLine(statusResult.stdout, 'backup retention');
      expect(line).toContain('3 copies (operator override');
      expect(line).toContain('unbounded days');
    });

    test('health-check cadence shows its source, and an override replaces it', async () => {
      await cli.run(`module import ${backupModulePath}`);
      expect(
        policyLine((await cli.run(`module status ${backupModuleId}`)).stdout, 'health check'),
      ).toBe('health check: 15m (from the manifest)');

      (
        await cli.run(`module config set ${backupModuleId} health_check_interval 1h`)
      ).expectSuccess();

      expect(
        policyLine((await cli.run(`module status ${backupModuleId}`)).stdout, 'health check'),
      ).toBe('health check: hourly (operator override; manifest suggests 15m)');
    });

    test('manual reads as not watched, and unsetting resumes the manifest cadence', async () => {
      await cli.run(`module import ${backupModulePath}`);
      await cli.run(`module config set ${backupModuleId} health_check_interval manual`);

      expect(
        policyLine((await cli.run(`module status ${backupModuleId}`)).stdout, 'health check'),
      ).toContain('manual');

      await cli.run(`module config unset ${backupModuleId} health_check_interval`);
      expect(
        policyLine((await cli.run(`module status ${backupModuleId}`)).stdout, 'health check'),
      ).toBe('health check: 15m (from the manifest)');
    });

    test('a module with no on_backup hook says so rather than promising a cadence', async () => {
      await cli.run(`module import ${modulePath}`);

      const statusResult = await cli.run(`module status ${moduleId}`);
      expect(policyLine(statusResult.stdout, 'backup cadence')).toContain('not backed up');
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
  describe('a failed on_uninstall stops the removal and errors the module', () => {
    // The module must NOT be deleted, must be left readable as broken, and must
    // NOT be preceded by a question. Previously this asked "continue removing
    // anyway?" in a TTY and silently continued when not one — so a scripted
    // removal orphaned whatever the hook half-did, and `module list` still
    // showed the module as healthy because nothing ever wrote its state.
    test('without --force: refuses, marks ERROR, and leaves the module in place', async () => {
      process.env.CELILO_DB_PATH = ctx.dbPath;
      const { getDb } = await import('../../src/db/client');
      const { eq } = await import('drizzle-orm');
      const { modules: modulesTable } = await import('../../src/db/schema');
      const db = getDb();

      (await cli.run(`module import ${modulePath}`)).expectSuccess();

      // Point on_uninstall at a script that does not exist, so the hook fails
      // for a real reason rather than a mocked one.
      const row = db.select().from(modulesTable).where(eq(modulesTable.id, moduleId)).get();
      const manifest = (row?.manifestData ?? {}) as Record<string, unknown>;
      db.update(modulesTable)
        .set({
          state: 'INSTALLED',
          manifestData: {
            ...manifest,
            hooks: {
              ...((manifest.hooks as Record<string, unknown>) ?? {}),
              on_uninstall: { script: './scripts/does-not-exist.ts', timeout: 5000 },
            },
          },
        })
        .where(eq(modulesTable.id, moduleId))
        .run();

      const result = await cli.run(`module remove ${moduleId}`);
      result.expectFailure();

      // Still there, and now readable as broken rather than healthy.
      const after = db.select().from(modulesTable).where(eq(modulesTable.id, moduleId)).get();
      expect(after).toBeDefined();
      expect(after?.state).toBe('ERROR');
      expect(after?.errorMessage).toContain('on_uninstall failed');

      // And it must say what to do next, naming --force as the deliberate
      // after-remediation path rather than a retry.
      expect(result.stderr).toContain('--force');
      expect(result.stderr).toContain('has NOT been removed');
    });

    test('with --force: removes it anyway, for use after manual remediation', async () => {
      process.env.CELILO_DB_PATH = ctx.dbPath;
      const { getDb } = await import('../../src/db/client');
      const { eq } = await import('drizzle-orm');
      const { modules: modulesTable } = await import('../../src/db/schema');
      const db = getDb();

      (await cli.run(`module import ${modulePath}`)).expectSuccess();
      const row = db.select().from(modulesTable).where(eq(modulesTable.id, moduleId)).get();
      const manifest = (row?.manifestData ?? {}) as Record<string, unknown>;
      db.update(modulesTable)
        .set({
          state: 'INSTALLED',
          manifestData: {
            ...manifest,
            hooks: {
              ...((manifest.hooks as Record<string, unknown>) ?? {}),
              on_uninstall: { script: './scripts/does-not-exist.ts', timeout: 5000 },
            },
          },
        })
        .where(eq(modulesTable.id, moduleId))
        .run();

      (await cli.run(`module remove ${moduleId} --force`)).expectSuccess();

      expect(
        db.select().from(modulesTable).where(eq(modulesTable.id, moduleId)).get(),
      ).toBeUndefined();
    });
  });
});
