import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runCli, runCliExpectingFailure } from '../../src/test-utils/cli';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('Plugin Generation', () => {
  let ctx: IntegrationTestContext;
  const pluginPath = './test-fixtures/plugins/artifact-test';
  const pluginId = 'artifact-test';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();

    // Setup system config (required for generation)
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

    // Import and configure plugin
    runCli(ctx.cli, `plugin import ${pluginPath}`);
    runCli(ctx.cli, `plugin config set ${pluginId} hostname test-host`);
    runCli(ctx.cli, `plugin config set ${pluginId} container_ip "10.0.10.100/24"`);

    // Note: artifact-test declares build artifacts but we don't run build
    // This allows us to test error handling
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  describe('file generation', () => {
    test('fails when build not complete', () => {
      // artifact-test declares build artifacts, so generation requires build first
      const stderr = runCliExpectingFailure(ctx.cli, `plugin generate ${pluginId}`);
      expect(stderr).toContain('requires build step before generation');
    });
  });

  describe('generation requirements', () => {
    test('requires plugin to be configured', () => {
      // Import unconfigured plugin
      runCli(ctx.cli, `plugin remove ${pluginId}`);
      runCli(ctx.cli, `plugin import ${pluginPath}`);

      // Generation should fail with clear error (missing config)
      expect(() => {
        runCli(ctx.cli, `plugin generate ${pluginId}`);
      }).toThrow();
    });

    test('fails for non-existent plugin', () => {
      expect(() => {
        runCli(ctx.cli, 'plugin generate non-existent-plugin');
      }).toThrow();
    });
  });
});
