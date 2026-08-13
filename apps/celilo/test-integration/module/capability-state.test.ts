/**
 * Integration tests: capability state enforcement on deploy
 *
 * Verifies that `celilo module deploy` blocks when required capability
 * providers are imported but not yet deployed (state = CONFIGURED, not INSTALLED/VERIFIED).
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';
import { skipIntegration } from '../../src/test-utils/integration-guard';

// Same ansible-galaxy dependency as dns-external-generation: importing these
// modules installs their declared collections (celilo#703).
describe.skipIf(skipIntegration({ tools: ['ansible-galaxy'] }))(
  'Deploy capability state enforcement',
  () => {
    let ctx: IntegrationTestContext;
    let cli: CLIContext;

    beforeEach(async () => {
      ctx = await setupIntegrationTest();
      cli = await CLIContext.create('src/cli/index.ts', {
        CELILO_DB_PATH: ctx.dbPath,
        CELILO_DATA_DIR: ctx.dataDir,
      });

      (await cli.run('system config set dns.primary 192.168.0.1')).expectSuccess();
      (await cli.run('system config set dns.fallback "8.8.8.8"')).expectSuccess();
      (await cli.run('system config set network.bridge vmbr0')).expectSuccess();
      (await cli.run('system config set network.dmz.vlan 10')).expectSuccess();
      (await cli.run('system config set network.dmz.gateway 10.0.10.1')).expectSuccess();
      (await cli.run('system config set network.dmz.subnet "10.0.10.0/24"')).expectSuccess();
      (await cli.run('system config set network.app.vlan 20')).expectSuccess();
      (await cli.run('system config set network.app.gateway 10.0.20.1')).expectSuccess();
      (await cli.run('system config set network.app.subnet "10.0.20.0/24"')).expectSuccess();
      (
        await cli.run(
          'system config set ssh.public_key "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC... test@celilo"',
        )
      ).expectSuccess();
      (await cli.run('system secret set proxmox.root_password test-password')).expectSuccess();
      (await cli.run('system secret set proxmox.api_token_id root@pam!terraform')).expectSuccess();
      (
        await cli.run('system secret set proxmox.api_token_secret test-token-secret')
      ).expectSuccess();
    });

    afterEach(async () => {
      await cli.dispose();
      await ctx.cleanup();
    });

    test('blocks deploy when dns_registrar provider is only imported (CONFIGURED)', async () => {
      // Import namecheap (provides dns_registrar) — but do NOT deploy it.
      // State will be CONFIGURED, which should block dependents from deploying.
      (await cli.run('module import ../../modules/namecheap')).expectSuccess();
      (await cli.run('module import ../../modules/greenwave')).expectSuccess();
      (await cli.run('module import ../../modules/iptables')).expectSuccess();
      (await cli.run('module import ../../modules/caddy')).expectSuccess();

      // Configure caddy fully so missing-vars isn't the reason for failure
      (await cli.run('module config set caddy hostname caddy')).expectSuccess();
      (await cli.run('module config set caddy hostnames \'["www.example.com"]\'')).expectSuccess();
      (await cli.run('module config set caddy acme_email admin@example.com')).expectSuccess();
      (
        await cli.run('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir')
      ).expectSuccess();

      // Deploy should fail because dns_registrar (namecheap) and firewall (greenwave/iptables)
      // are CONFIGURED not INSTALLED/VERIFIED.
      const result = await cli.run('module deploy caddy');
      expect(result.exitCode).not.toBe(0);
      const output = result.stdout + result.stderr;
      expect(output).toMatch(
        /Missing required capabilities|dns_registrar|Deploy provider modules first/i,
      );
    }, 60000);

    test('blocks deploy when firewall provider is only imported (CONFIGURED)', async () => {
      // greenwave provides firewall — import but don't deploy
      (await cli.run('module import ../../modules/namecheap')).expectSuccess();
      (await cli.run('module import ../../modules/greenwave')).expectSuccess();
      (await cli.run('module import ../../modules/iptables')).expectSuccess();
      (await cli.run('module import ../../modules/caddy')).expectSuccess();

      (await cli.run('module config set caddy hostname caddy')).expectSuccess();
      (await cli.run('module config set caddy hostnames \'["www.example.com"]\'')).expectSuccess();
      (await cli.run('module config set caddy acme_email admin@example.com')).expectSuccess();
      (
        await cli.run('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir')
      ).expectSuccess();

      const result = await cli.run('module deploy caddy');
      expect(result.exitCode).not.toBe(0);
      const output = result.stdout + result.stderr;
      expect(output).toMatch(
        /Missing required capabilities|firewall|Deploy provider modules first/i,
      );
    }, 60000);
  },
);
