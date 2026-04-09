import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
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
  const packagePath = '/tmp/conductor/test-module-spaces.netapp';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();

    // Create /tmp/conductor directory for package output
    const tmpConductor = '/tmp/conductor';
    if (!existsSync(tmpConductor)) {
      mkdirSync(tmpConductor, { recursive: true });
    }

    // Create persistent CLI process (reused for all commands)
    cli = await CLIContext.create('src/cli/index.ts', {
      CONDUCTOR_DB_PATH: ctx.dbPath,
      CONDUCTOR_DATA_DIR: ctx.dataDir,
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
        'system config set ssh.public_key "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC... test@conductor"',
      )
    ).expectSuccess();
    (await cli.run('system config set primary_domain example.com')).expectSuccess();
    (await cli.run('system config set admin.email admin@example.com')).expectSuccess();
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
      (
        await cli.run(`module config set ${moduleId} container_ip "10.0.20.200/24"`)
      ).expectSuccess();

      const result = await cli.run(`module config get ${moduleId}`);

      expect(result.stdout).toContain('hostname');
      expect(result.stdout).toContain('container_ip');
    });
  });

  describe('generation with spaces in path', () => {
    beforeEach(async () => {
      (await cli.run(`module import "${modulePath}"`)).expectSuccess();
      (await cli.run(`module config set ${moduleId} hostname test-app`)).expectSuccess();
      (
        await cli.run(`module config set ${moduleId} container_ip "10.0.20.200/24"`)
      ).expectSuccess();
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
      const storedPath = execSync(
        `sqlite3 ${ctx.dbPath} "SELECT source_path FROM modules WHERE id='${moduleId}';"`,
        { encoding: 'utf-8', stdio: 'pipe' },
      ).trim();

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
