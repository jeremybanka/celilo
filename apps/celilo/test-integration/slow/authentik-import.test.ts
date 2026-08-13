/**
 * Integration tests for the authentik module
 *
 * Tests:
 * - Module imports successfully with valid manifest
 * - Secret auto-generation via manifest `generate` field
 * - Module configuration and generation
 *
 * Lives in `test-integration/slow/` rather than `module/` because it is the
 * scheduling outlier, not because it is a different kind of test: 182s for six
 * tests, versus ~99s for the other eighteen files in `module/` combined. It is
 * the whole reason the PR gate cannot simply run `test-integration/` — and its
 * 30s hooks were already observed timing out under full-suite load (passing in
 * isolation, failing inside the run), which is the fastest route to a new gate
 * being called flaky and switched off again. `slow/` runs nightly, where it has
 * the runner to itself; everything else gates every PR. See celilo#703.
 */

import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';

// beforeEach does 14 CLI commands (system config + 3 module imports) — slow under full suite load.
// 30s was not enough: these hooks passed in isolation and timed out inside the full run.
setDefaultTimeout(90_000);
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';
import { skipIntegration } from '../../src/test-utils/integration-guard';

// `module import` installs the manifest's Ansible collections via
// `ansible-galaxy`, absent on the `native` runner — the first nightly failed all
// six here on "Failed to install community.general" (celilo#703 / celilo#715).
describe.skipIf(skipIntegration({ tools: ['ansible-galaxy'] }))('Authentik Module', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  const modulePath = '../../modules/authentik';
  const moduleId = 'authentik';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();

    cli = await CLIContext.create('src/cli/index.ts', {
      CELILO_DB_PATH: ctx.dbPath,
      CELILO_DATA_DIR: ctx.dataDir,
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
        'system config set ssh.public_key "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC... test@celilo"',
      )
    ).expectSuccess();
    // primary_domain and admin.email were removed from system config in
    // MANIFEST_V2 Phase 2 D9 — they live in dns_registrar/authentik now.
    (await cli.run('system secret set proxmox.root_password test-password')).expectSuccess();
    (await cli.run('system secret set proxmox.api_token_id root@pam!terraform')).expectSuccess();
    (await cli.run('system secret set proxmox.api_token_secret test-token-secret')).expectSuccess();

    // Import dependency modules that provide required capabilities
    // authentik requires: public_web (caddy), dns_registrar (namecheap), firewall (greenwave)
    (await cli.run('module import ../../modules/namecheap')).expectSuccess();
    (await cli.run('module import ../../modules/greenwave')).expectSuccess();
    (await cli.run('module import ../../modules/caddy')).expectSuccess();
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
      expect(result.stdout).toContain('authentik');
    });
  });

  describe('configuration', () => {
    test('sets and retrieves module config', async () => {
      (await cli.run(`module import ${modulePath}`)).expectSuccess();

      (await cli.run(`module config set ${moduleId} hostname authentik`)).expectSuccess();

      const result = await cli.run(`module config get ${moduleId} hostname`);
      result.expectSuccess();
      expect(result.stdout).toContain('authentik');
    });

    test('sets authentik_version config', async () => {
      (await cli.run(`module import ${modulePath}`)).expectSuccess();

      (await cli.run(`module config set ${moduleId} authentik_version "2024.8.3"`)).expectSuccess();

      const result = await cli.run(`module config get ${moduleId} authentik_version`);
      result.expectSuccess();
      expect(result.stdout).toContain('2024.8.3');
    });

    test('rejects invalid config keys', async () => {
      (await cli.run(`module import ${modulePath}`)).expectSuccess();

      const result = await cli.run(`module config set ${moduleId} nonexistent_key value`);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain('Invalid config key');
    });
  });

  describe('remove', () => {
    test('removes module successfully', async () => {
      (await cli.run(`module import ${modulePath}`)).expectSuccess();

      const result = await cli.run(`module remove ${moduleId}`);
      result.expectSuccess();

      const listResult = await cli.run('module list');
      listResult.expectSuccess();
      expect(listResult.stdout).not.toContain('authentik');
    });
  });
});
