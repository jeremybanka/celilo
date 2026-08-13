/**
 * DNS External module — full generation workflow.
 *
 * Originally `describe.skip`d with the TODO "secrets path changed to
 * group_vars/all/secrets.yml — tests need updating". Re-enabled by:
 *
 * - Porting from runCli() (legacy spawn-per-command) to CLIContext (the
 *   project's persistent-process pattern, see CLAUDE.md).
 * - Updating the secrets file path to its current location at
 *   ansible/inventory/group_vars/all/secrets.yml (was ansible/secrets.yml
 *   before the inventory restructure).
 * - Removing the `system config set primary_domain` calls — that key was
 *   removed from system config in MANIFEST_V2 D9 and now lives in
 *   per-module variables.
 *
 * The capability secret (dns_external.tsig) is set by writing directly
 * to the capability_secrets table via the helper below. There's still
 * no CLI command for setting capability secrets; that's the long-lived
 * Phase 0 gap and not something this test fixes.
 */

import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encryptSecret } from '../../src/secrets/encryption';
import { getOrCreateMasterKey } from '../../src/secrets/master-key';
import { startBusResponderFixture } from '../../src/test-utils/bus-responder';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';
import { skipIntegration } from '../../src/test-utils/integration-guard';

// `module import` installs the manifest's Ansible collections via
// `ansible-galaxy` (src/ansible/dependencies.ts), which the `native` CI runner
// has no ansible for — every test here died on "Failed to install
// community.general". Skipped by NAME so the missing tool is legible, rather
// than dropping the directory from ci.yml's list (celilo#703).
describe.skipIf(skipIntegration({ tools: ['ansible-galaxy'] }))(
  'DNS External Module - Full Generation Workflow',
  () => {
    const modulePath = './test-fixtures/modules/dns-external';
    const moduleId = 'dns-external';

    /**
     * Set a capability secret directly in the database. There's no CLI
     * command for this in Phase 0; the import flow registers the secret
     * metadata as a capability_secrets row with NULL encrypted_value, and
     * this helper fills in the encrypted material.
     */
    async function setCapabilitySecret(
      ctx: IntegrationTestContext,
      capabilityName: string,
      secretName: string,
      secretValue: string,
    ): Promise<void> {
      const masterKey = await getOrCreateMasterKey();
      const encrypted = encryptSecret(secretValue, masterKey);

      const db = new Database(ctx.dbPath);
      try {
        const capability = db
          .prepare('SELECT id FROM capabilities WHERE module_id = ? AND capability_name = ?')
          .get(moduleId, capabilityName) as { id: number } | undefined;

        if (!capability) {
          throw new Error(`Capability ${capabilityName} not found for module ${moduleId}`);
        }

        db.prepare(
          `UPDATE capability_secrets
         SET encrypted_value = ?, iv = ?, auth_tag = ?, updated_at = unixepoch()
         WHERE capability_id = ? AND name = ?`,
        ).run(encrypted.encryptedValue, encrypted.iv, encrypted.authTag, capability.id, secretName);
      } finally {
        db.close();
      }
    }

    // Shared setup for read-only file generation tests. Generation runs
    // once in beforeAll and every test inspects the resulting files.
    describe('file generation (read-only)', () => {
      let ctx: IntegrationTestContext;
      let cli: CLIContext;
      let generatedDir: string;

      beforeAll(async () => {
        ctx = await setupIntegrationTest();
        cli = await CLIContext.create('src/cli/index.ts', {
          CELILO_DB_PATH: ctx.dbPath,
          CELILO_DATA_DIR: ctx.dataDir,
        });

        // System config (only the still-valid keys)
        (await cli.run('system config set dns.primary 192.168.0.1')).expectSuccess();
        (await cli.run('system config set dns.fallback "8.8.8.8 1.1.1.1"')).expectSuccess();
        (await cli.run('system config set network.internal.gateway 192.168.0.254')).expectSuccess();

        // Import module (registers dns_external capability and tsig secret metadata)
        (await cli.run(`module import ${modulePath}`)).expectSuccess();

        // Set capability secret value (no CLI for this — see helper above)
        await setCapabilitySecret(
          ctx,
          'dns_external',
          'tsig',
          'dGVzdC10c2lnLWtleS1mb3ItZG5zLWV4dGVybmFsCg==',
        );

        // Configure the module
        (await cli.run(`module config set ${moduleId} hostname dns-ext`)).expectSuccess();
        (await cli.run(`module config set ${moduleId} vps_ip 192.0.2.20`)).expectSuccess();
        (
          await cli.run(`module config set ${moduleId} vps_hostname dns-ext.example.net`)
        ).expectSuccess();
        (await cli.run(`module config set ${moduleId} primary_domain example.net`)).expectSuccess();
        (
          await cli.run(`module config set ${moduleId} tsig_key_name ddns_lunacycle`)
        ).expectSuccess();
        (
          await cli.run(`module config set ${moduleId} home_tunnel_ip "10.255.254.1/30"`)
        ).expectSuccess();
        (
          await cli.run(`module config set ${moduleId} vps_tunnel_ip "10.255.254.2/30"`)
        ).expectSuccess();
        (await cli.run(`module config set ${moduleId} tunnel_listen_port 51821`)).expectSuccess();
        (
          await cli.run(
            `module config set ${moduleId} home_networks "10.0.10.0/24,10.0.20.0/24,10.0.30.0/24"`,
          )
        ).expectSuccess();
        (
          await cli.run(
            `module config set ${moduleId} zone_records '[{"name":"@","type":"A","value":"192.0.2.20"},{"name":"www","type":"A","value":"192.0.2.20"}]'`,
          )
        ).expectSuccess();

        // Module secrets (WireGuard keys)
        (
          await cli.run(
            `module secret set ${moduleId} wireguard_vps_private_key "YBoqvRF1v8nHKUqg4H5L2BO3WMlE5p7C5L2jYvEOzWE="`,
          )
        ).expectSuccess();
        (
          await cli.run(
            `module secret set ${moduleId} wireguard_home_public_key "jF9xE8HqKSfF5dqR6S9L6L5V7R8S9L0K1M2N3O4P5Q6="`,
          )
        ).expectSuccess();

        // Generate ONCE for all read-only tests
        const genResult = await cli.run(`module generate ${moduleId}`);
        genResult.expectSuccess();
        const combined = `${genResult.stdout}\n${genResult.stderr}`;
        expect(combined).toContain('generated');

        generatedDir = join(ctx.dataDir, 'modules', moduleId, 'generated');
      }, 60000);

      afterAll(async () => {
        await cli.dispose();
        await ctx.cleanup();
      });

      test('generates all expected files', () => {
        // ansible files
        expect(existsSync(join(generatedDir, 'ansible/playbook.yml'))).toBe(true);
        expect(
          existsSync(join(generatedDir, 'ansible/roles/dns_authoritative/tasks/main.yml')),
        ).toBe(true);
        expect(
          existsSync(
            join(generatedDir, 'ansible/roles/dns_authoritative/tasks/wireguard_tunnel.yml'),
          ),
        ).toBe(true);
        expect(
          existsSync(join(generatedDir, 'ansible/roles/dns_authoritative/templates/knot.conf.j2')),
        ).toBe(true);
        expect(
          existsSync(join(generatedDir, 'ansible/roles/dns_authoritative/templates/wg1.conf.j2')),
        ).toBe(true);
        expect(
          existsSync(join(generatedDir, 'ansible/roles/dns_authoritative/templates/zonefile.j2')),
        ).toBe(true);
        expect(
          existsSync(join(generatedDir, 'ansible/roles/dns_authoritative/handlers/main.yml')),
        ).toBe(true);

        // inventory files
        expect(existsSync(join(generatedDir, 'ansible/inventory/hosts.ini'))).toBe(true);
        expect(existsSync(join(generatedDir, 'ansible/inventory/host_vars/dns-ext.yml'))).toBe(
          true,
        );
        expect(existsSync(join(generatedDir, 'ansible/inventory/group_vars/all.yml'))).toBe(true);

        // Secrets file at the post-restructure path
        expect(existsSync(join(generatedDir, 'ansible/inventory/group_vars/all/secrets.yml'))).toBe(
          true,
        );
      });

      test('ansible inventory contains correct structure', () => {
        const hostsIni = readFileSync(join(generatedDir, 'ansible/inventory/hosts.ini'), 'utf-8');

        expect(hostsIni).toContain('[dns-external]');
        expect(hostsIni).toContain('dns-ext');
      });

      test('ansible host_vars contains actual values not templates', () => {
        const hostVars = readFileSync(
          join(generatedDir, 'ansible/inventory/host_vars/dns-ext.yml'),
          'utf-8',
        );

        // host_vars should have actual values (not $self: templates)
        expect(hostVars).toContain('vps_ip:');
        expect(hostVars).toContain('192.0.2.20');
        expect(hostVars).toContain('primary_domain:');
        expect(hostVars).toContain('example.net');
        expect(hostVars).toContain('vps_hostname:');
        expect(hostVars).toContain('dns-ext.example.net');
        expect(hostVars).not.toContain('$self:');
      });

      test('ansible group_vars contains system config values', () => {
        const groupVars = readFileSync(
          join(generatedDir, 'ansible/inventory/group_vars/all.yml'),
          'utf-8',
        );

        // group_vars should have system-wide config (no $system: placeholders)
        expect(groupVars).toContain('dns_primary:');
        expect(groupVars).toContain('192.168.0.1');
        expect(groupVars).not.toContain('$system:');
      });

      test('ansible templates use Jinja2 syntax not Celilo syntax', () => {
        const knotConf = readFileSync(
          join(generatedDir, 'ansible/roles/dns_authoritative/templates/knot.conf.j2'),
          'utf-8',
        );

        expect(knotConf).toMatch(/\{\{.*\}\}/); // Has Jinja2 variables
        expect(knotConf).not.toContain('$self:');
        expect(knotConf).not.toContain('$system:');
        expect(knotConf).not.toContain('$secret:');
      });

      test('secrets are encrypted in ansible vault', () => {
        const secretsFile = readFileSync(
          join(generatedDir, 'ansible/inventory/group_vars/all/secrets.yml'),
          'utf-8',
        );

        expect(secretsFile).toContain('$ANSIBLE_VAULT');
        // Plaintext secret values must not appear in the file
        expect(secretsFile).not.toContain('YBoqvRF1v8nHKUqg4H5L2BO3WMlE5p7C5L2jYvEOzWE=');
      });

      test('wireguard tunnel configuration is generated', () => {
        const wgConf = readFileSync(
          join(generatedDir, 'ansible/roles/dns_authoritative/templates/wg1.conf.j2'),
          'utf-8',
        );

        expect(wgConf).toContain('[Interface]');
        expect(wgConf).toContain('[Peer]');
        expect(wgConf).toMatch(/\{\{.*\}\}/);
      });

      test('knot DNS configuration is generated', () => {
        const knotConf = readFileSync(
          join(generatedDir, 'ansible/roles/dns_authoritative/templates/knot.conf.j2'),
          'utf-8',
        );

        expect(knotConf).toContain('server:');
        expect(knotConf).toContain('zone:');
        expect(knotConf).toMatch(/\{\{.*\}\}/);
      });

      test('zone file template is generated', () => {
        const zonefile = readFileSync(
          join(generatedDir, 'ansible/roles/dns_authoritative/templates/zonefile.j2'),
          'utf-8',
        );

        expect(zonefile).toContain('SOA');
        expect(zonefile).toMatch(/\{\{.*\}\}/);
      });
    });

    describe('idempotency', () => {
      let ctx: IntegrationTestContext;
      let cli: CLIContext;

      beforeAll(async () => {
        ctx = await setupIntegrationTest();
        cli = await CLIContext.create('src/cli/index.ts', {
          CELILO_DB_PATH: ctx.dbPath,
          CELILO_DATA_DIR: ctx.dataDir,
        });

        (await cli.run('system config set dns.primary 192.168.0.1')).expectSuccess();
        (await cli.run('system config set dns.fallback "8.8.8.8 1.1.1.1"')).expectSuccess();
        (await cli.run('system config set network.internal.gateway 192.168.0.254')).expectSuccess();

        (await cli.run(`module import ${modulePath}`)).expectSuccess();
        await setCapabilitySecret(
          ctx,
          'dns_external',
          'tsig',
          'dGVzdC10c2lnLWtleS1mb3ItZG5zLWV4dGVybmFsCg==',
        );

        (await cli.run(`module config set ${moduleId} hostname dns-ext`)).expectSuccess();
        (await cli.run(`module config set ${moduleId} vps_ip 192.0.2.20`)).expectSuccess();
        (
          await cli.run(`module config set ${moduleId} vps_hostname dns-ext.example.net`)
        ).expectSuccess();
        (await cli.run(`module config set ${moduleId} primary_domain example.net`)).expectSuccess();
        (
          await cli.run(`module config set ${moduleId} tsig_key_name ddns_lunacycle`)
        ).expectSuccess();
        (
          await cli.run(`module config set ${moduleId} home_tunnel_ip "10.255.254.1/30"`)
        ).expectSuccess();
        (
          await cli.run(`module config set ${moduleId} vps_tunnel_ip "10.255.254.2/30"`)
        ).expectSuccess();
        (await cli.run(`module config set ${moduleId} tunnel_listen_port 51821`)).expectSuccess();
        (
          await cli.run(
            `module config set ${moduleId} home_networks "10.0.10.0/24,10.0.20.0/24,10.0.30.0/24"`,
          )
        ).expectSuccess();
        (
          await cli.run(
            `module config set ${moduleId} zone_records '[{"name":"@","type":"A","value":"192.0.2.20"}]'`,
          )
        ).expectSuccess();

        (
          await cli.run(
            `module secret set ${moduleId} wireguard_vps_private_key "YBoqvRF1v8nHKUqg4H5L2BO3WMlE5p7C5L2jYvEOzWE="`,
          )
        ).expectSuccess();
        (
          await cli.run(
            `module secret set ${moduleId} wireguard_home_public_key "jF9xE8HqKSfF5dqR6S9L6L5V7R8S9L0K1M2N3O4P5Q6="`,
          )
        ).expectSuccess();
      }, 60000);

      afterAll(async () => {
        await cli.dispose();
        await ctx.cleanup();
      });

      test('generates successfully twice without errors', async () => {
        const result1 = await cli.run(`module generate ${moduleId}`);
        result1.expectSuccess();
        expect(`${result1.stdout}\n${result1.stderr}`).toContain('generated');

        // Second generation should overwrite cleanly
        const result2 = await cli.run(`module generate ${moduleId}`);
        result2.expectSuccess();
        expect(`${result2.stdout}\n${result2.stderr}`).toContain('generated');

        // Files should still exist after the second pass
        const generatedDir = join(ctx.dataDir, 'modules', moduleId, 'generated');
        expect(existsSync(join(generatedDir, 'ansible/playbook.yml'))).toBe(true);
        expect(existsSync(join(generatedDir, 'ansible/inventory/group_vars/all/secrets.yml'))).toBe(
          true,
        );
      });
    });

    describe('validation', () => {
      let ctx: IntegrationTestContext;
      let cli: CLIContext;

      beforeAll(async () => {
        ctx = await setupIntegrationTest();
        cli = await CLIContext.create('src/cli/index.ts', {
          CELILO_DB_PATH: ctx.dbPath,
          CELILO_DATA_DIR: ctx.dataDir,
        });

        (await cli.run('system config set dns.primary 192.168.0.1')).expectSuccess();
        (await cli.run('system config set dns.fallback "8.8.8.8 1.1.1.1"')).expectSuccess();
        (await cli.run('system config set network.internal.gateway 192.168.0.254')).expectSuccess();
      }, 30000);

      afterAll(async () => {
        await cli.dispose();
        await ctx.cleanup();
      });

      // module generate fires a bus event for any missing user_provided
      // secret (here: wireguard_home_public_key). With no responder the
      // CLI subprocess hangs forever waiting on busInterview, so each
      // validation test attaches a programmatic responder for the duration
      // of the run. The responder also lets us assert which keys actually
      // got requested — a regression on that signal would mean a missing
      // value silently passed through.
      test('fails if required config missing', async () => {
        (await cli.run(`module import ${modulePath}`)).expectSuccess();
        await setCapabilitySecret(
          ctx,
          'dns_external',
          'tsig',
          'dGVzdC10c2lnLWtleS1mb3ItZG5zLWV4dGVybmFsCg==',
        );

        // Only set hostname, deliberately omit vps_ip
        (await cli.run(`module config set ${moduleId} hostname dns-ext`)).expectSuccess();

        const responder = startBusResponderFixture({
          busDbPath: ctx.busDbPath,
          celiloDbPath: ctx.dbPath,
          dataDir: ctx.dataDir,
          secrets: {
            [`${moduleId}.wireguard_home_public_key`]:
              'jF9xE8HqKSfF5dqR6S9L6L5V7R8S9L0K1M2N3O4P5Q6=',
          },
        });

        try {
          const result = await cli.run(`module generate ${moduleId}`);
          expect(result.exitCode).not.toBe(0);
          // Confirm the responder fielded the secret request — otherwise
          // the test would be passing for the wrong reason (e.g. generate
          // erroring before secrets are checked).
          expect(responder.seenSecretKeys()).toContain(`${moduleId}.wireguard_home_public_key`);
        } finally {
          responder.close();
        }

        // Cleanup so the next test starts fresh
        (await cli.run(`module remove ${moduleId}`)).expectSuccess();
      }, 30000);

      test('fails if capability secret missing', async () => {
        (await cli.run(`module import ${modulePath}`)).expectSuccess();
        // Deliberately do NOT call setCapabilitySecret here.

        (await cli.run(`module config set ${moduleId} hostname dns-ext`)).expectSuccess();
        (await cli.run(`module config set ${moduleId} vps_ip 192.0.2.20`)).expectSuccess();

        const responder = startBusResponderFixture({
          busDbPath: ctx.busDbPath,
          celiloDbPath: ctx.dbPath,
          dataDir: ctx.dataDir,
          secrets: {
            [`${moduleId}.wireguard_home_public_key`]:
              'jF9xE8HqKSfF5dqR6S9L6L5V7R8S9L0K1M2N3O4P5Q6=',
          },
        });

        try {
          const result = await cli.run(`module generate ${moduleId}`);
          expect(result.exitCode).not.toBe(0);
          const combined = `${result.stdout}\n${result.stderr}`;
          expect(combined).toMatch(/Missing required capability secrets/i);
        } finally {
          responder.close();
        }

        (await cli.run(`module remove ${moduleId}`)).expectSuccess();
      }, 30000);

      // Positive-path coverage of the responder pathway for `module
      // generate`: we leave the user_provided wireguard secret unset
      // (the only secret that actually requires a responder), attach a
      // responder fixture to supply it, and verify generation succeeds
      // end-to-end. The auto-generated secrets fill themselves in
      // without involving the bus.
      test('responder-supplied secret unblocks successful generation', async () => {
        (await cli.run(`module import ${modulePath}`)).expectSuccess();
        await setCapabilitySecret(
          ctx,
          'dns_external',
          'tsig',
          'dGVzdC10c2lnLWtleS1mb3ItZG5zLWV4dGVybmFsCg==',
        );

        // Set every required user config so generation gets past the
        // config-validation check.
        (await cli.run(`module config set ${moduleId} hostname dns-ext`)).expectSuccess();
        (await cli.run(`module config set ${moduleId} vps_ip 192.0.2.20`)).expectSuccess();
        (
          await cli.run(`module config set ${moduleId} vps_hostname dns-ext.example.net`)
        ).expectSuccess();
        (await cli.run(`module config set ${moduleId} primary_domain example.net`)).expectSuccess();
        (
          await cli.run(`module config set ${moduleId} tsig_key_name ddns_lunacycle`)
        ).expectSuccess();
        (
          await cli.run(`module config set ${moduleId} home_tunnel_ip "10.255.254.1/30"`)
        ).expectSuccess();
        (
          await cli.run(`module config set ${moduleId} vps_tunnel_ip "10.255.254.2/30"`)
        ).expectSuccess();
        (await cli.run(`module config set ${moduleId} tunnel_listen_port 51821`)).expectSuccess();
        (
          await cli.run(
            `module config set ${moduleId} home_networks "10.0.10.0/24,10.0.20.0/24,10.0.30.0/24"`,
          )
        ).expectSuccess();
        (
          await cli.run(
            `module config set ${moduleId} zone_records '[{"name":"@","type":"A","value":"192.0.2.20"}]'`,
          )
        ).expectSuccess();

        const responder = startBusResponderFixture({
          busDbPath: ctx.busDbPath,
          celiloDbPath: ctx.dbPath,
          dataDir: ctx.dataDir,
          secrets: {
            [`${moduleId}.wireguard_home_public_key`]:
              'jF9xE8HqKSfF5dqR6S9L6L5V7R8S9L0K1M2N3O4P5Q6=',
          },
        });

        try {
          const result = await cli.run(`module generate ${moduleId}`);
          result.expectSuccess();
          // The responder must have actually fielded the secret request
          // — if it didn't, the test could be passing because of a
          // future change that pre-fills the secret some other way.
          expect(responder.seenSecretKeys()).toContain(`${moduleId}.wireguard_home_public_key`);
        } finally {
          responder.close();
        }

        (await cli.run(`module remove ${moduleId}`)).expectSuccess();
      }, 30000);

      // Lock in the fail-fast behaviour: with no responder running and
      // stdin not a TTY (the test subprocess), module generate must
      // refuse to call busInterview rather than hang. The error message
      // must name the missing secret + suggest at least one of the
      // documented escape hatches (interactive, secret set, events
      // respond) so a user reading it knows how to recover.
      test('fails fast when missing secret has no responder available', async () => {
        (await cli.run(`module import ${modulePath}`)).expectSuccess();
        await setCapabilitySecret(
          ctx,
          'dns_external',
          'tsig',
          'dGVzdC10c2lnLWtleS1mb3ItZG5zLWV4dGVybmFsCg==',
        );

        // Configure everything except the user_provided secret. No
        // responder fixture this time.
        (await cli.run(`module config set ${moduleId} hostname dns-ext`)).expectSuccess();
        (await cli.run(`module config set ${moduleId} vps_ip 192.0.2.20`)).expectSuccess();

        const result = await cli.run(`module generate ${moduleId}`);
        expect(result.exitCode).not.toBe(0);
        const combined = `${result.stdout}\n${result.stderr}`;
        expect(combined).toMatch(/wireguard_home_public_key/);
        expect(combined).toMatch(/No responder is running/);
        expect(combined).toMatch(/celilo events respond/);

        (await cli.run(`module remove ${moduleId}`)).expectSuccess();
      }, 30000);
    });
  },
);
