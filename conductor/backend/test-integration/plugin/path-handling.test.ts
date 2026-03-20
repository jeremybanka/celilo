import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runCli } from '../../src/test-utils/cli';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('Path Handling with Spaces', () => {
  let ctx: IntegrationTestContext;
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

    // Setup system config
    runCli(ctx.cli, 'system config set dns.primary 192.168.0.1');
    runCli(ctx.cli, 'system config set dns.fallback "8.8.8.8 1.1.1.1"');
    runCli(ctx.cli, 'system config set routing.internal_gateway 192.168.0.254');
    runCli(
      ctx.cli,
      'system config set proxmox.api_url "https://proxmox.example.com:8006/api2/json"',
    );
    runCli(ctx.cli, 'system config set proxmox.default_target_node pve');
    runCli(
      ctx.cli,
      'system config set proxmox.lxc_template "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst"',
    );
    runCli(ctx.cli, 'system config set network.bridge vmbr0');
    runCli(ctx.cli, 'system config set network.dmz.vlan 10');
    runCli(ctx.cli, 'system config set network.dmz.gateway 10.0.10.1');
    runCli(ctx.cli, 'system config set network.dmz.subnet "10.0.10.0/24"');
    runCli(
      ctx.cli,
      'system config set ssh.public_key "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC... test@conductor"',
    );
    runCli(ctx.cli, 'system config set primary_domain example.com');
    runCli(ctx.cli, 'system config set admin.email admin@example.com');
    runCli(ctx.cli, 'system secret set proxmox.root_password test-password');
    runCli(ctx.cli, 'system secret set proxmox.api_token_id root@pam!terraform');
    runCli(ctx.cli, 'system secret set proxmox.api_token_secret test-token-secret');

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

    await ctx.cleanup();
  });

  describe('import from path with spaces', () => {
    test('imports plugin from path with spaces', () => {
      const output = runCli(ctx.cli, `plugin import "${pluginPath}"`);

      expect(output).toContain(pluginId);
    });

    test('lists imported plugin', () => {
      runCli(ctx.cli, `plugin import "${pluginPath}"`);

      const listOutput = runCli(ctx.cli, 'plugin list');

      expect(listOutput).toContain(pluginId);
    });
  });

  describe('configuration with spaces in path', () => {
    beforeEach(() => {
      runCli(ctx.cli, `plugin import "${pluginPath}"`);
    });

    test('configures plugin imported from path with spaces', () => {
      runCli(ctx.cli, `plugin config set ${pluginId} hostname test-app`);
      runCli(ctx.cli, `plugin config set ${pluginId} container_ip "10.0.20.200/24"`);

      const output = runCli(ctx.cli, `plugin config get ${pluginId}`);

      expect(output).toContain('hostname');
      expect(output).toContain('container_ip');
    });
  });

  describe('generation with spaces in path', () => {
    beforeEach(() => {
      runCli(ctx.cli, `plugin import "${pluginPath}"`);
      runCli(ctx.cli, `plugin config set ${pluginId} hostname test-app`);
      runCli(ctx.cli, `plugin config set ${pluginId} container_ip "10.0.20.200/24"`);
    });

    test('generation fails gracefully (no templates)', () => {
      // This plugin has no templates, so generation should fail
      // but it should fail gracefully without crashing
      expect(() => {
        runCli(ctx.cli, `plugin generate ${pluginId}`);
      }).toThrow();
    });
  });

  describe('packaging with spaces in path', () => {
    beforeEach(() => {
      runCli(ctx.cli, `plugin import "${pluginPath}"`);
    });

    test('packages plugin from stored path', () => {
      // Get stored plugin path
      const storedPath = execSync(
        `sqlite3 ${ctx.dbPath} "SELECT source_path FROM plugins WHERE id='${pluginId}';"`,
        { encoding: 'utf-8', stdio: 'pipe' },
      ).trim();

      runCli(ctx.cli, `package "${storedPath}" --output "${packagePath}"`);

      expect(existsSync(packagePath)).toBe(true);
    });

    test('packages plugin using source path directly', () => {
      const output = runCli(ctx.cli, `package "${pluginPath}" --output "${packagePath}"`);

      expect(output).toContain('test-plugin-spaces.netapp');
      expect(existsSync(packagePath)).toBe(true);
    });

    test('re-imports from package', () => {
      // Package using original path
      runCli(ctx.cli, `package "${pluginPath}" --output "${packagePath}"`);

      // Remove
      runCli(ctx.cli, `plugin remove ${pluginId}`);

      // Re-import
      runCli(ctx.cli, `plugin import "${packagePath}"`);

      const listOutput = runCli(ctx.cli, 'plugin list');

      expect(listOutput).toContain(pluginId);
    });
  });

  describe('removal with spaces in path', () => {
    beforeEach(() => {
      runCli(ctx.cli, `plugin import "${pluginPath}"`);
    });

    test('removes plugin imported from path with spaces', () => {
      runCli(ctx.cli, `plugin remove ${pluginId}`);

      const listOutput = runCli(ctx.cli, 'plugin list');

      expect(listOutput).not.toContain(pluginId);
    });
  });
});
