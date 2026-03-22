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
  const pluginPath = 'test-fixtures/paths-with-spaces/test plugin';
  const pluginId = 'test-plugin';
  const packagePath = '/tmp/conductor/test-plugin-spaces.netapp';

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
    test('imports plugin from path with spaces', async () => {
      const result = await cli.run(`plugin import "${pluginPath}"`);

      expect(result.stdout).toContain(pluginId);
    });

    test('lists imported plugin', async () => {
      (await cli.run(`plugin import "${pluginPath}"`)).expectSuccess();

      const listResult = await cli.run('plugin list');

      expect(listResult.stdout).toContain(pluginId);
    });
  });

  describe('configuration with spaces in path', () => {
    beforeEach(async () => {
      (await cli.run(`plugin import "${pluginPath}"`)).expectSuccess();
    });

    test('configures plugin imported from path with spaces', async () => {
      (await cli.run(`plugin config set ${pluginId} hostname test-app`)).expectSuccess();
      (await cli.run(`plugin config set ${pluginId} container_ip "10.0.20.200/24"`)).expectSuccess();

      const result = await cli.run(`plugin config get ${pluginId}`);

      expect(result.stdout).toContain('hostname');
      expect(result.stdout).toContain('container_ip');
    });
  });

  describe('generation with spaces in path', () => {
    beforeEach(async () => {
      (await cli.run(`plugin import "${pluginPath}"`)).expectSuccess();
      (await cli.run(`plugin config set ${pluginId} hostname test-app`)).expectSuccess();
      (await cli.run(`plugin config set ${pluginId} container_ip "10.0.20.200/24"`)).expectSuccess();
    });

    test('generation fails gracefully (no templates)', async () => {
      // This plugin has no templates, so generation should fail
      // but it should fail gracefully without crashing
      const result = await cli.run(`plugin generate ${pluginId}`);
      expect(result.exitCode).not.toBe(0);
    });
  });

  describe('packaging with spaces in path', () => {
    beforeEach(async () => {
      (await cli.run(`plugin import "${pluginPath}"`)).expectSuccess();
    });

    test('packages plugin from stored path', async () => {
      // Get stored plugin path
      const storedPath = execSync(
        `sqlite3 ${ctx.dbPath} "SELECT source_path FROM plugins WHERE id='${pluginId}';"`,
        { encoding: 'utf-8', stdio: 'pipe' },
      ).trim();

      (await cli.run(`package "${storedPath}" --output "${packagePath}"`)).expectSuccess();

      expect(existsSync(packagePath)).toBe(true);
    });

    test('packages plugin using source path directly', async () => {
      const result = await cli.run(`package "${pluginPath}" --output "${packagePath}"`);

      expect(result.stdout).toContain('test-plugin-spaces.netapp');
      expect(existsSync(packagePath)).toBe(true);
    });

    test('re-imports from package', async () => {
      // Package using original path
      (await cli.run(`package "${pluginPath}" --output "${packagePath}"`)).expectSuccess();

      // Remove
      (await cli.run(`plugin remove ${pluginId}`)).expectSuccess();

      // Re-import
      (await cli.run(`plugin import "${packagePath}"`)).expectSuccess();

      const listResult = await cli.run('plugin list');

      expect(listResult.stdout).toContain(pluginId);
    });
  });

  describe('removal with spaces in path', () => {
    beforeEach(async () => {
      (await cli.run(`plugin import "${pluginPath}"`)).expectSuccess();
    });

    test('removes plugin imported from path with spaces', async () => {
      (await cli.run(`plugin remove ${pluginId}`)).expectSuccess();

      const listResult = await cli.run('plugin list');

      expect(listResult.stdout).not.toContain(pluginId);
    });
  });
});
