import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('Artifact Test Module', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  const modulePath = './test-fixtures/modules/artifact-test';
  const moduleId = 'artifact-test';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();

    // Create persistent CLI process (reused for all commands)
    cli = await CLIContext.create('src/cli/index.ts', {
      CONDUCTOR_DB_PATH: ctx.dbPath,
      CONDUCTOR_DATA_DIR: ctx.dataDir,
    });

    // Setup system config (required for module generation)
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
    test('imports module successfully', async () => {
      const result = await cli.run(`module import ${modulePath}`);
      expect(result.stdout).toContain('artifact-test');
    });

    test('lists imported module', async () => {
      (await cli.run(`module import ${modulePath}`)).expectSuccess();
      const listResult = await cli.run('module list');
      expect(listResult.stdout).toContain('artifact-test');
    });
  });

  describe('configuration', () => {
    beforeEach(async () => {
      (await cli.run(`module import ${modulePath}`)).expectSuccess();
    });

    test('sets and retrieves module config', async () => {
      (await cli.run(`module config set ${moduleId} hostname test-host`)).expectSuccess();
      (
        await cli.run(`module config set ${moduleId} container_ip "10.0.10.100/24"`)
      ).expectSuccess();

      const result = await cli.run(`module config get ${moduleId}`);

      expect(result.stdout).toContain('hostname');
      expect(result.stdout).toContain('container_ip');
    });

    test('sets all required configuration', async () => {
      (await cli.run(`module config set ${moduleId} hostname test-host`)).expectSuccess();
      (
        await cli.run(`module config set ${moduleId} container_ip "10.0.10.100/24"`)
      ).expectSuccess();

      const result = await cli.run(`module config get ${moduleId}`);

      expect(result.stdout).toContain('hostname');
      expect(result.stdout).toContain('container_ip');
    });
  });

  describe('validation', () => {
    beforeEach(async () => {
      (await cli.run(`module import ${modulePath}`)).expectSuccess();
    });

    test('accepts valid string values', async () => {
      const result = await cli.run(`module config set ${moduleId} hostname test-app`);

      expect(result.stdout).toContain(`Set config for ${moduleId}`);
    });

    test('accepts valid CIDR notation', async () => {
      const result = await cli.run(`module config set ${moduleId} container_ip "10.0.20.200/24"`);

      expect(result.stdout).toContain(`Set config for ${moduleId}`);
    });
  });

  describe('remove', () => {
    beforeEach(async () => {
      (await cli.run(`module import ${modulePath}`)).expectSuccess();
    });

    test('removes module successfully', async () => {
      (await cli.run('module remove artifact-test')).expectSuccess();

      const listResult = await cli.run('module list');

      expect(listResult.stdout).not.toContain('artifact-test');
    });

    test('config operations fail after removal', async () => {
      (await cli.run('module remove artifact-test')).expectSuccess();

      const getResult = await cli.run('module config get artifact-test');
      expect(getResult.exitCode).not.toBe(0);

      const setResult = await cli.run('module config set artifact-test vmid 2120');
      expect(setResult.exitCode).not.toBe(0);
    });
  });
});
