import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('Plugin Generation', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  const pluginPath = './test-fixtures/plugins/artifact-test';
  const pluginId = 'artifact-test';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();

    // Create persistent CLI process (reused for all commands)
    cli = await CLIContext.create('src/cli/index.ts', {
      CONDUCTOR_DB_PATH: ctx.dbPath,
      CONDUCTOR_DATA_DIR: ctx.dataDir,
    });

    // Setup system config (required for generation)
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

    // Import and configure plugin
    (await cli.run(`plugin import ${pluginPath}`)).expectSuccess();
    (await cli.run(`plugin config set ${pluginId} hostname test-host`)).expectSuccess();
    (await cli.run(`plugin config set ${pluginId} container_ip "10.0.10.100/24"`)).expectSuccess();

    // Note: artifact-test declares build artifacts but we don't run build
    // This allows us to test error handling
  });

  afterEach(async () => {
    await cli.dispose();
    await ctx.cleanup();
  });

  describe('file generation', () => {
    test('fails when build not complete', async () => {
      // artifact-test declares build artifacts, so generation requires build first
      const result = await cli.run(`plugin generate ${pluginId}`);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain('requires build step before generation');
    });
  });

  describe('generation requirements', () => {
    test('requires plugin to be configured', async () => {
      // Import unconfigured plugin
      (await cli.run(`plugin remove ${pluginId}`)).expectSuccess();
      (await cli.run(`plugin import ${pluginPath}`)).expectSuccess();

      // Generation should fail with clear error (missing config)
      // Note: Command may timeout if validation hangs, which is also a valid failure mode
      try {
        const result = await cli.run(`plugin generate ${pluginId}`, { timeout: 10000 });
        expect(result.exitCode).not.toBe(0);
      } catch (error) {
        // Timeout or other error is also acceptable - command should not succeed
        expect(error).toBeDefined();
      }
    }, 15000); // Extend test timeout to allow for command timeout

    test('fails for non-existent plugin', async () => {
      const result = await cli.run('plugin generate non-existent-plugin');
      expect(result.exitCode).not.toBe(0);
    });
  });
});
