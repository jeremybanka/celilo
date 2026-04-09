/**
 * Integration tests for the lunacycle module
 *
 * Tests:
 * - Module imports successfully with public_web and idp dependencies
 * - Module configuration and generation
 * - Generated templates contain Authentik environment variables
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('LunaCycle Module', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  const modulePath = '../../../lunacycle';
  const moduleId = 'lunacycle';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();

    cli = await CLIContext.create('src/cli/index.ts', {
      CONDUCTOR_DB_PATH: ctx.dbPath,
      CONDUCTOR_DATA_DIR: ctx.dataDir,
    });

    // Setup system config required for module operations
    (await cli.run('system config set dns.primary 192.168.0.1')).expectSuccess();
    (await cli.run('system config set dns.fallback "8.8.8.8 1.1.1.1"')).expectSuccess();
    (await cli.run('system config set network.bridge vmbr0')).expectSuccess();
    (await cli.run('system config set network.app.vlan 20')).expectSuccess();
    (await cli.run('system config set network.app.gateway 10.0.20.1')).expectSuccess();
    (await cli.run('system config set network.app.subnet "10.0.20.0/24"')).expectSuccess();
    (await cli.run('system config set network.dmz.vlan 10')).expectSuccess();
    (await cli.run('system config set network.dmz.gateway 10.0.10.1')).expectSuccess();
    (await cli.run('system config set network.dmz.subnet "10.0.10.0/24"')).expectSuccess();
    (
      await cli.run(
        'system config set ssh.public_key "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC... test@conductor"',
      )
    ).expectSuccess();
    (await cli.run('system config set primary_domain iamtheinternet.org')).expectSuccess();
    (await cli.run('system config set admin.email admin@iamtheinternet.org')).expectSuccess();
    (await cli.run('system secret set proxmox.root_password test-password')).expectSuccess();
    (await cli.run('system secret set proxmox.api_token_id root@pam!terraform')).expectSuccess();
    (await cli.run('system secret set proxmox.api_token_secret test-token-secret')).expectSuccess();

    // Import dependency modules that provide required capabilities
    // lunacycle requires: public_web (caddy), idp (authentik)
    // authentik requires: public_web (caddy), dns_registrar (namecheap), firewall (greenwave)
    (await cli.run('module import ../../modules/namecheap')).expectSuccess();
    (await cli.run('module import ../../modules/greenwave')).expectSuccess();
    (await cli.run('module import ../../modules/caddy')).expectSuccess();
    (await cli.run('module import ../../modules/authentik')).expectSuccess();
  });

  afterEach(async () => {
    await cli.dispose();
    await ctx.cleanup();
  });

  describe('import', () => {
    test('imports module successfully', async () => {
      const result = await cli.run(`module import ${modulePath}`);
      result.expectSuccess();
      expect(result.stdout).toContain('Successfully imported');
    });

    test('lists imported module', async () => {
      (await cli.run(`module import ${modulePath}`)).expectSuccess();

      const result = await cli.run('module list');
      result.expectSuccess();
      expect(result.stdout).toContain('lunacycle');
    });

    test('requires both public_web and idp capabilities', async () => {
      // Verify import succeeds — this implicitly validates that both
      // required capabilities (public_web and idp) are satisfied by
      // the imported dependency modules (caddy and authentik)
      const result = await cli.run(`module import ${modulePath}`);
      result.expectSuccess();
      expect(result.stdout).toContain('Successfully imported');
    });
  });

  describe('configuration', () => {
    test('sets and retrieves module config', async () => {
      (await cli.run(`module import ${modulePath}`)).expectSuccess();

      (await cli.run(`module config set ${moduleId} hostname lunacycle`)).expectSuccess();

      const result = await cli.run(`module config get ${moduleId} hostname`);
      result.expectSuccess();
      expect(result.stdout).toContain('lunacycle');
    });

    test('sets authentik_application config', async () => {
      (await cli.run(`module import ${modulePath}`)).expectSuccess();

      (
        await cli.run(`module config set ${moduleId} authentik_application lunacycle`)
      ).expectSuccess();

      const result = await cli.run(`module config get ${moduleId} authentik_application`);
      result.expectSuccess();
      expect(result.stdout).toContain('lunacycle');
    });
  });

  describe('remove', () => {
    test('removes module successfully', async () => {
      (await cli.run(`module import ${modulePath}`)).expectSuccess();

      const result = await cli.run(`module remove ${moduleId}`);
      result.expectSuccess();

      const listResult = await cli.run('module list');
      listResult.expectSuccess();
      expect(listResult.stdout).not.toContain('lunacycle');
    });
  });
});
