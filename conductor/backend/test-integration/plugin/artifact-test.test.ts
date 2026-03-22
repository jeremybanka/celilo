import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('Artifact Test Plugin', () => {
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

    // Setup system config (required for plugin generation)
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
  });

  afterEach(async () => {
    await cli.dispose();
    await ctx.cleanup();
  });

  describe('import', () => {
    test('imports plugin successfully', async () => {
      const result = await cli.run(`plugin import ${pluginPath}`);
      expect(result.stdout).toContain('artifact-test');
    });

    test('lists imported plugin', async () => {
      (await cli.run(`plugin import ${pluginPath}`)).expectSuccess();
      const listResult = await cli.run('plugin list');
      expect(listResult.stdout).toContain('artifact-test');
    });
  });

  describe('configuration', () => {
    beforeEach(async () => {
      (await cli.run(`plugin import ${pluginPath}`)).expectSuccess();
    });

    test('sets and retrieves plugin config', async () => {
      (await cli.run(`plugin config set ${pluginId} hostname test-host`)).expectSuccess();
      (await cli.run(`plugin config set ${pluginId} container_ip "10.0.10.100/24"`)).expectSuccess();

      const result = await cli.run(`plugin config get ${pluginId}`);

      expect(result.stdout).toContain('hostname');
      expect(result.stdout).toContain('container_ip');
    });

    test('sets all required configuration', async () => {
      (await cli.run(`plugin config set ${pluginId} hostname test-host`)).expectSuccess();
      (await cli.run(`plugin config set ${pluginId} container_ip "10.0.10.100/24"`)).expectSuccess();

      const result = await cli.run(`plugin config get ${pluginId}`);

      expect(result.stdout).toContain('hostname');
      expect(result.stdout).toContain('container_ip');
    });
  });

  describe('validation', () => {
    beforeEach(async () => {
      (await cli.run(`plugin import ${pluginPath}`)).expectSuccess();
    });

    test('accepts valid string values', async () => {
      const result = await cli.run(`plugin config set ${pluginId} hostname test-app`);

      expect(result.stdout).toContain(`Set config for ${pluginId}`);
    });

    test('accepts valid CIDR notation', async () => {
      const result = await cli.run(`plugin config set ${pluginId} container_ip "10.0.20.200/24"`);

      expect(result.stdout).toContain(`Set config for ${pluginId}`);
    });
  });

  describe('remove', () => {
    beforeEach(async () => {
      (await cli.run(`plugin import ${pluginPath}`)).expectSuccess();
    });

    test('removes plugin successfully', async () => {
      (await cli.run('plugin remove artifact-test')).expectSuccess();

      const listResult = await cli.run('plugin list');

      expect(listResult.stdout).not.toContain('artifact-test');
    });

    test('config operations fail after removal', async () => {
      (await cli.run('plugin remove artifact-test')).expectSuccess();

      const getResult = await cli.run('plugin config get artifact-test');
      expect(getResult.exitCode).not.toBe(0);

      const setResult = await cli.run('plugin config set artifact-test vmid 2120');
      expect(setResult.exitCode).not.toBe(0);
    });
  });
});
