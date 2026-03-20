import { Database } from 'bun:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { encryptSecret } from '../../src/secrets/encryption';
import { getOrCreateMasterKey } from '../../src/secrets/master-key';
import { runCli } from '../../src/test-utils/cli';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('DNS External Plugin - Full Generation Workflow', () => {
  let ctx: IntegrationTestContext;
  const pluginPath = './test-fixtures/plugins/dns-external';
  const pluginId = 'dns-external';

  /**
   * Helper to set capability secret directly in database
   * (In Phase 0, no CLI command exists for this)
   */
  async function setCapabilitySecret(
    capabilityName: string,
    secretName: string,
    secretValue: string,
  ) {
    const masterKey = await getOrCreateMasterKey();
    const encrypted = encryptSecret(secretValue, masterKey);

    // Open database connection
    const db = new Database(ctx.dbPath);

    // Get capability ID
    const capability = db
      .prepare('SELECT id FROM capabilities WHERE plugin_id = ? AND capability_name = ?')
      .get(pluginId, capabilityName) as { id: number } | undefined;

    if (!capability) {
      db.close();
      throw new Error(`Capability ${capabilityName} not found for plugin ${pluginId}`);
    }

    // Update secret with encrypted value
    db.prepare(
      `UPDATE capability_secrets
			 SET encrypted_value = ?, iv = ?, auth_tag = ?, updated_at = unixepoch()
			 WHERE capability_id = ? AND name = ?`,
    ).run(encrypted.encryptedValue, encrypted.iv, encrypted.authTag, capability.id, secretName);

    db.close();
  }

  // Shared setup for read-only file generation tests
  describe('file generation (read-only)', () => {
    let generatedDir: string;

    beforeAll(async () => {
      ctx = await setupIntegrationTest();

      // Setup system config (required for generation)
      runCli(ctx.cli, 'system config set dns.primary 192.168.0.1');
      runCli(ctx.cli, 'system config set dns.fallback "8.8.8.8 1.1.1.1"');
      runCli(ctx.cli, 'system config set routing.internal_gateway 192.168.0.254');
      runCli(ctx.cli, 'system config set primary_domain example.com');

      // Import plugin (capability secret metadata will be registered, values set below)
      runCli(ctx.cli, `plugin import ${pluginPath}`);

      // Set capability secret (dns_external.tsig)
      await setCapabilitySecret(
        'dns_external',
        'tsig',
        'dGVzdC10c2lnLWtleS1mb3ItZG5zLWV4dGVybmFsCg==',
      );

      // Configure plugin
      runCli(ctx.cli, `plugin config set ${pluginId} hostname dns-ext`);
      runCli(ctx.cli, `plugin config set ${pluginId} vps_ip 192.0.2.20`);
      runCli(ctx.cli, `plugin config set ${pluginId} vps_hostname dns-ext.example.net`);
      runCli(ctx.cli, `plugin config set ${pluginId} primary_domain example.net`);
      runCli(ctx.cli, `plugin config set ${pluginId} tsig_key_name ddns_lunacycle`);
      runCli(ctx.cli, `plugin config set ${pluginId} home_tunnel_ip "10.255.254.1/30"`);
      runCli(ctx.cli, `plugin config set ${pluginId} vps_tunnel_ip "10.255.254.2/30"`);
      runCli(ctx.cli, `plugin config set ${pluginId} tunnel_listen_port 51821`);
      runCli(
        ctx.cli,
        `plugin config set ${pluginId} home_networks "10.0.10.0/24,10.0.20.0/24,10.0.30.0/24"`,
      );
      runCli(
        ctx.cli,
        `plugin config set ${pluginId} zone_records '[{"name":"@","type":"A","value":"192.0.2.20"},{"name":"www","type":"A","value":"192.0.2.20"}]'`,
      );

      // Set plugin secrets
      runCli(
        ctx.cli,
        `secret set ${pluginId} wireguard_vps_private_key "YBoqvRF1v8nHKUqg4H5L2BO3WMlE5p7C5L2jYvEOzWE="`,
      );
      runCli(
        ctx.cli,
        `secret set ${pluginId} wireguard_home_public_key "jF9xE8HqKSfF5dqR6S9L6L5V7R8S9L0K1M2N3O4P5Q6="`,
      );

      // Generate ONCE for all tests
      const output = runCli(ctx.cli, `plugin generate ${pluginId}`);

      // Verify success message
      expect(output).toContain('generated');

      // Set generated directory for all tests
      generatedDir = join(ctx.dataDir, 'plugins', pluginId, 'generated');
    });

    afterAll(async () => {
      await ctx.cleanup();
    });

    test('generates all expected files', () => {
      // Files already generated in beforeAll, just check they exist

      // Check ansible files
      expect(existsSync(join(generatedDir, 'ansible/playbook.yml'))).toBe(true);
      expect(existsSync(join(generatedDir, 'ansible/roles/dns_authoritative/tasks/main.yml'))).toBe(
        true,
      );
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

      // Check inventory files
      expect(existsSync(join(generatedDir, 'ansible/inventory/hosts.ini'))).toBe(true);
      expect(existsSync(join(generatedDir, 'ansible/inventory/host_vars/dns-ext.yml'))).toBe(true);
      expect(existsSync(join(generatedDir, 'ansible/inventory/group_vars/all.yml'))).toBe(true);

      // Check secrets file (dns-external declares secrets)
      expect(existsSync(join(generatedDir, 'ansible/secrets.yml'))).toBe(true);
    });

    test('ansible inventory contains correct structure', () => {
      const hostsIni = readFileSync(join(generatedDir, 'ansible/inventory/hosts.ini'), 'utf-8');

      // Check inventory structure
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
      expect(hostVars).toContain('dns-ext.example.net'); // Auto-derived
      expect(hostVars).not.toContain('$self:');
    });

    test('ansible group_vars contains system config values', () => {
      const groupVars = readFileSync(
        join(generatedDir, 'ansible/inventory/group_vars/all.yml'),
        'utf-8',
      );

      // group_vars should have system-wide config
      expect(groupVars).toContain('dns_primary:');
      expect(groupVars).toContain('192.168.0.1');
      expect(groupVars).toContain('primary_domain:');
      expect(groupVars).toContain('example.com');
      expect(groupVars).not.toContain('$system:');
    });

    test('ansible templates use Jinja2 syntax not Conductor syntax', () => {
      const knotConf = readFileSync(
        join(generatedDir, 'ansible/roles/dns_authoritative/templates/knot.conf.j2'),
        'utf-8',
      );

      // Templates should use Ansible Jinja2 syntax
      expect(knotConf).toMatch(/\{\{.*\}\}/); // Has Jinja2 variables
      expect(knotConf).not.toContain('$self:'); // No Conductor syntax
      expect(knotConf).not.toContain('$system:'); // No Conductor syntax
      expect(knotConf).not.toContain('$secret:'); // No Conductor syntax
    });

    test('secrets are encrypted in ansible vault', () => {
      const secrets = readFileSync(join(generatedDir, 'ansible/secrets.yml'), 'utf-8');

      // Secrets file should be ansible-vault encrypted
      expect(secrets).toContain('$ANSIBLE_VAULT');
      // Should not contain plaintext plugin secret values
      expect(secrets).not.toContain('YBoqvRF1v8nHKUqg4H5L2BO3WMlE5p7C5L2jYvEOzWE=');
    });

    test('wireguard tunnel configuration is generated', () => {
      const wgConf = readFileSync(
        join(generatedDir, 'ansible/roles/dns_authoritative/templates/wg1.conf.j2'),
        'utf-8',
      );

      // Check wireguard config has expected structure
      expect(wgConf).toContain('[Interface]');
      expect(wgConf).toContain('[Peer]');
      // Should use Jinja2 variables, not plaintext secrets
      expect(wgConf).toMatch(/\{\{.*\}\}/);
    });

    test('knot DNS configuration is generated', () => {
      const knotConf = readFileSync(
        join(generatedDir, 'ansible/roles/dns_authoritative/templates/knot.conf.j2'),
        'utf-8',
      );

      // Check knot config has expected structure
      expect(knotConf).toContain('server:');
      expect(knotConf).toContain('zone:');
      // Should use Jinja2 variables for dynamic values
      expect(knotConf).toMatch(/\{\{.*\}\}/);
    });

    test('zone file template is generated', () => {
      const zonefile = readFileSync(
        join(generatedDir, 'ansible/roles/dns_authoritative/templates/zonefile.j2'),
        'utf-8',
      );

      // Check zone file has DNS records structure
      expect(zonefile).toContain('SOA');
      // Should use Jinja2 variables for dynamic values
      expect(zonefile).toMatch(/\{\{.*\}\}/);
    });
  });

  describe('idempotency', () => {
    beforeEach(async () => {
      ctx = await setupIntegrationTest();

      // Setup system config
      runCli(ctx.cli, 'system config set dns.primary 192.168.0.1');
      runCli(ctx.cli, 'system config set dns.fallback "8.8.8.8 1.1.1.1"');
      runCli(ctx.cli, 'system config set routing.internal_gateway 192.168.0.254');
      runCli(ctx.cli, 'system config set primary_domain example.com');

      // Import and configure plugin
      runCli(ctx.cli, `plugin import ${pluginPath}`);
      await setCapabilitySecret(
        'dns_external',
        'tsig',
        'dGVzdC10c2lnLWtleS1mb3ItZG5zLWV4dGVybmFsCg==',
      );

      runCli(ctx.cli, `plugin config set ${pluginId} hostname dns-ext`);
      runCli(ctx.cli, `plugin config set ${pluginId} vps_ip 192.0.2.20`);
      runCli(ctx.cli, `plugin config set ${pluginId} vps_hostname dns-ext.example.net`);
      runCli(ctx.cli, `plugin config set ${pluginId} primary_domain example.net`);
      runCli(ctx.cli, `plugin config set ${pluginId} tsig_key_name ddns_lunacycle`);
      runCli(ctx.cli, `plugin config set ${pluginId} home_tunnel_ip "10.255.254.1/30"`);
      runCli(ctx.cli, `plugin config set ${pluginId} vps_tunnel_ip "10.255.254.2/30"`);
      runCli(ctx.cli, `plugin config set ${pluginId} tunnel_listen_port 51821`);
      runCli(
        ctx.cli,
        `plugin config set ${pluginId} home_networks "10.0.10.0/24,10.0.20.0/24,10.0.30.0/24"`,
      );
      runCli(
        ctx.cli,
        `plugin config set ${pluginId} zone_records '[{"name":"@","type":"A","value":"192.0.2.20"},{"name":"www","type":"A","value":"192.0.2.20"}]'`,
      );

      runCli(
        ctx.cli,
        `secret set ${pluginId} wireguard_vps_private_key "YBoqvRF1v8nHKUqg4H5L2BO3WMlE5p7C5L2jYvEOzWE="`,
      );
      runCli(
        ctx.cli,
        `secret set ${pluginId} wireguard_home_public_key "jF9xE8HqKSfF5dqR6S9L6L5V7R8S9L0K1M2N3O4P5Q6="`,
      );
    });

    afterEach(async () => {
      await ctx.cleanup();
    });

    test('generates successfully twice without errors', () => {
      // First generation
      const output1 = runCli(ctx.cli, `plugin generate ${pluginId}`);
      expect(output1).toContain('generated');

      // Second generation (should overwrite cleanly)
      const output2 = runCli(ctx.cli, `plugin generate ${pluginId}`);
      expect(output2).toContain('generated');

      // Files should still exist and be valid
      const generatedDir = join(ctx.dataDir, 'plugins', pluginId, 'generated');
      expect(existsSync(join(generatedDir, 'ansible/playbook.yml'))).toBe(true);
      expect(existsSync(join(generatedDir, 'ansible/secrets.yml'))).toBe(true);
    });
  });

  describe('validation', () => {
    beforeEach(async () => {
      ctx = await setupIntegrationTest();

      // Setup system config
      runCli(ctx.cli, 'system config set dns.primary 192.168.0.1');
      runCli(ctx.cli, 'system config set dns.fallback "8.8.8.8 1.1.1.1"');
      runCli(ctx.cli, 'system config set routing.internal_gateway 192.168.0.254');
      runCli(ctx.cli, 'system config set primary_domain example.com');
    });

    afterEach(async () => {
      await ctx.cleanup();
    });

    test('fails if required config missing', async () => {
      // Import plugin
      runCli(ctx.cli, `plugin import ${pluginPath}`);

      // Set capability secret
      await setCapabilitySecret(
        'dns_external',
        'tsig',
        'dGVzdC10c2lnLWtleS1mb3ItZG5zLWV4dGVybmFsCg==',
      );

      // Only set minimal config (missing vps_ip)
      runCli(ctx.cli, `plugin config set ${pluginId} hostname dns-ext`);

      // Generation should fail
      expect(() => {
        runCli(ctx.cli, `plugin generate ${pluginId}`);
      }).toThrow();
    }, 15000); // Increased timeout for import + capability secret operations

    test('fails if capability secret missing', () => {
      // Import plugin
      runCli(ctx.cli, `plugin import ${pluginPath}`);

      // Configure plugin fully but don't set capability secret
      runCli(ctx.cli, `plugin config set ${pluginId} hostname dns-ext`);
      runCli(ctx.cli, `plugin config set ${pluginId} vps_ip 192.0.2.20`);

      // Generation should fail with missing capability secret error
      expect(() => {
        runCli(ctx.cli, `plugin generate ${pluginId}`);
      }).toThrow(/Missing required capability secrets/);
    }, 10000); // Increase timeout for import operations
  });
});
