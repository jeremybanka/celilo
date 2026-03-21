import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runCli } from '../../src/test-utils/cli';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('Artifact Test Plugin', () => {
  let ctx: IntegrationTestContext;
  const pluginPath = './test-fixtures/plugins/artifact-test';
  const pluginId = 'artifact-test';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();

    // Setup system config (required for plugin generation)
    runCli(ctx.cli, 'system config set dns.primary 192.168.0.1');
    runCli(ctx.cli, 'system config set dns.fallback "8.8.8.8 1.1.1.1"');
    runCli(ctx.cli, 'system config set network.internal.gateway 192.168.0.254');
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
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  describe('import', () => {
    test('imports plugin successfully', () => {
      const output = runCli(ctx.cli, `plugin import ${pluginPath}`);
      expect(output).toContain('artifact-test');
    });

    test('lists imported plugin', () => {
      runCli(ctx.cli, `plugin import ${pluginPath}`);
      const listOutput = runCli(ctx.cli, 'plugin list');
      expect(listOutput).toContain('artifact-test');
    });
  });

  describe('configuration', () => {
    beforeEach(() => {
      runCli(ctx.cli, `plugin import ${pluginPath}`);
    });

    test('sets and retrieves plugin config', () => {
      runCli(ctx.cli, `plugin config set ${pluginId} hostname test-host`);
      runCli(ctx.cli, `plugin config set ${pluginId} container_ip "10.0.10.100/24"`);

      const output = runCli(ctx.cli, `plugin config get ${pluginId}`);

      expect(output).toContain('hostname');
      expect(output).toContain('container_ip');
    });

    test('sets all required configuration', () => {
      runCli(ctx.cli, `plugin config set ${pluginId} hostname test-host`);
      runCli(ctx.cli, `plugin config set ${pluginId} container_ip "10.0.10.100/24"`);

      const output = runCli(ctx.cli, `plugin config get ${pluginId}`);

      expect(output).toContain('hostname');
      expect(output).toContain('container_ip');
    });
  });

  describe('validation', () => {
    beforeEach(() => {
      runCli(ctx.cli, `plugin import ${pluginPath}`);
    });

    test('accepts valid string values', () => {
      const output = runCli(ctx.cli, `plugin config set ${pluginId} hostname test-app`);

      expect(output).toContain(`Set config for ${pluginId}`);
    });

    test('accepts valid CIDR notation', () => {
      const output = runCli(ctx.cli, `plugin config set ${pluginId} container_ip "10.0.20.200/24"`);

      expect(output).toContain(`Set config for ${pluginId}`);
    });
  });

  describe('remove', () => {
    beforeEach(() => {
      runCli(ctx.cli, `plugin import ${pluginPath}`);
    });

    test('removes plugin successfully', () => {
      runCli(ctx.cli, 'plugin remove artifact-test');

      const listOutput = runCli(ctx.cli, 'plugin list');

      expect(listOutput).not.toContain('artifact-test');
    });

    test('config operations fail after removal', () => {
      runCli(ctx.cli, 'plugin remove artifact-test');

      expect(() => {
        runCli(ctx.cli, 'plugin config get artifact-test');
      }).toThrow();

      expect(() => {
        runCli(ctx.cli, 'plugin config set artifact-test vmid 2120');
      }).toThrow();
    });
  });
});
