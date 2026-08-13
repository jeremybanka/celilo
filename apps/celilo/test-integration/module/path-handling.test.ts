import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('Path Handling with Spaces', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  const modulePath = 'test-fixtures/paths-with-spaces/test module';
  const moduleId = 'test-module';

  /**
   * The module's stored source_path, read straight from the test DB.
   *
   * Was `execSync("sqlite3 ...")`, which meant seven tests here silently
   * required the sqlite3 CLI — absent on the `native` CI runner, so they all
   * failed the moment this suite started gating PRs (celilo#703). bun:sqlite is
   * already a dependency and needs no external binary.
   */
  const storedSourcePath = (): string => {
    const db = new Database(ctx.dbPath, { readonly: true });
    try {
      const row = db.prepare('SELECT source_path FROM modules WHERE id = ?').get(moduleId) as
        | { source_path: string }
        | undefined;
      if (!row) throw new Error(`no modules row for '${moduleId}'`);
      return row.source_path;
    } finally {
      db.close();
    }
  };

  const packagePath = '/tmp/celilo/test-module-spaces.netapp';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();

    // Create /tmp/celilo directory for package output
    const tmpCelilo = '/tmp/celilo';
    if (!existsSync(tmpCelilo)) {
      mkdirSync(tmpCelilo, { recursive: true });
    }

    // Create persistent CLI process (reused for all commands)
    cli = await CLIContext.create('src/cli/index.ts', {
      CELILO_DB_PATH: ctx.dbPath,
      CELILO_DATA_DIR: ctx.dataDir,
    });

    // Setup system config
    (await cli.run('system config set dns.primary 192.168.0.1')).expectSuccess();
    (await cli.run('system config set dns.fallback "8.8.8.8 1.1.1.1"')).expectSuccess();
    (await cli.run('system config set network.bridge vmbr0')).expectSuccess();
    (await cli.run('system config set network.dmz.vlan 10')).expectSuccess();
    (await cli.run('system config set network.dmz.gateway 10.0.10.1')).expectSuccess();
    (await cli.run('system config set network.dmz.subnet "10.0.10.0/24"')).expectSuccess();
    (
      await cli.run(
        'system config set ssh.public_key "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC... test@celilo"',
      )
    ).expectSuccess();
    // primary_domain and admin.email were removed from system config in
    // MANIFEST_V2 Phase 2 D9 — they live in dns_registrar/authentik now.
    (await cli.run('system secret set proxmox.root_password test-password')).expectSuccess();
    (await cli.run('system secret set proxmox.api_token_id root@pam!terraform')).expectSuccess();
    (await cli.run('system secret set proxmox.api_token_secret test-token-secret')).expectSuccess();

    // Clean up any existing test package
    if (existsSync(packagePath)) {
      rmSync(packagePath);
    }
  });

  afterEach(async () => {
    // Cleanup test package
    if (existsSync(packagePath)) {
      rmSync(packagePath);
    }

    await cli.dispose();
    await ctx.cleanup();
  });

  describe('import from path with spaces', () => {
    test('imports module from path with spaces', async () => {
      const result = await cli.run(`module import "${modulePath}"`);

      expect(result.stdout).toContain(moduleId);
    });

    test('lists imported module', async () => {
      (await cli.run(`module import "${modulePath}"`)).expectSuccess();

      const listResult = await cli.run('module list');

      expect(listResult.stdout).toContain(moduleId);
    });
  });

  describe('configuration with spaces in path', () => {
    beforeEach(async () => {
      (await cli.run(`module import "${modulePath}"`)).expectSuccess();
    });

    test('configures module imported from path with spaces', async () => {
      (await cli.run(`module config set ${moduleId} hostname test-app`)).expectSuccess();
      (await cli.run(`module config set ${moduleId} target_ip "10.0.20.200/24"`)).expectSuccess();

      const result = await cli.run(`module config get ${moduleId}`);

      expect(result.stdout).toContain('hostname');
      expect(result.stdout).toContain('target_ip');
    });
  });

  describe('generation with spaces in path', () => {
    beforeEach(async () => {
      (await cli.run(`module import "${modulePath}"`)).expectSuccess();
      (await cli.run(`module config set ${moduleId} hostname test-app`)).expectSuccess();
      (await cli.run(`module config set ${moduleId} target_ip "10.0.20.200/24"`)).expectSuccess();
    });

    test('generation fails gracefully (no templates)', async () => {
      // This module has no templates, so generation should fail
      // but it should fail gracefully without crashing
      const result = await cli.run(`module generate ${moduleId}`);
      expect(result.exitCode).not.toBe(0);
    });
  });

  describe('packaging with spaces in path', () => {
    beforeEach(async () => {
      (await cli.run(`module import "${modulePath}"`)).expectSuccess();
    });

    test('packages module from stored path', async () => {
      // Get stored module path
      const storedPath = storedSourcePath();

      (await cli.run(`package "${storedPath}" --output "${packagePath}"`)).expectSuccess();

      expect(existsSync(packagePath)).toBe(true);
    });

    test('packages module using source path directly', async () => {
      const result = await cli.run(`package "${modulePath}" --output "${packagePath}"`);

      expect(result.stdout).toContain('test-module-spaces.netapp');
      expect(existsSync(packagePath)).toBe(true);
    });

    test('re-imports from package', async () => {
      // Package using original path
      (await cli.run(`package "${modulePath}" --output "${packagePath}"`)).expectSuccess();

      // Remove
      (await cli.run(`module remove ${moduleId}`)).expectSuccess();

      // Re-import
      (await cli.run(`module import "${packagePath}"`)).expectSuccess();

      const listResult = await cli.run('module list');

      expect(listResult.stdout).toContain(moduleId);
    });
  });

  describe('removal with spaces in path', () => {
    beforeEach(async () => {
      (await cli.run(`module import "${modulePath}"`)).expectSuccess();
    });

    test('removes module imported from path with spaces', async () => {
      (await cli.run(`module remove ${moduleId}`)).expectSuccess();

      const listResult = await cli.run('module list');

      expect(listResult.stdout).not.toContain(moduleId);
    });
  });
});
