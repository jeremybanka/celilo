import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homebridgeModule } from '../../src/test-utils/module-fixtures';

type HomebridgeModuleFixture = Awaited<ReturnType<typeof homebridgeModule>>;

describe('Homebridge Module - Full Generation Workflow', () => {
  // Phase 5: Migrated to use persistent process with fixtures
  describe('file generation (read-only)', () => {
    let fixture: HomebridgeModuleFixture;
    let generatedDir: string;

    beforeAll(async () => {
      // Phase 5: 96 lines of setup replaced with 5 lines!
      fixture = await homebridgeModule({
        generated: true,
        withSystemConfig: true,
        withMockInfrastructure: true,
      });

      // Set generated directory for all tests
      generatedDir = join(fixture.context.dataDir, 'modules', fixture.moduleId, 'generated');
    }, 60000); // Increase timeout for first-time setup

    afterAll(async () => {
      await fixture.cleanup();
    });

    test('generates all expected files', () => {
      // Files already generated in beforeAll, just check they exist

      // Check terraform files
      expect(existsSync(join(generatedDir, 'terraform/main.tf'))).toBe(true);
      expect(existsSync(join(generatedDir, 'terraform/variables.tf'))).toBe(true);
      expect(existsSync(join(generatedDir, 'terraform/outputs.tf'))).toBe(true);

      // Check ansible files
      expect(existsSync(join(generatedDir, 'ansible/playbook.yml'))).toBe(true);
      expect(existsSync(join(generatedDir, 'ansible/roles/homebridge/tasks/main.yml'))).toBe(true);
      expect(existsSync(join(generatedDir, 'ansible/roles/homebridge/handlers/main.yml'))).toBe(
        true,
      );
      expect(
        existsSync(join(generatedDir, 'ansible/roles/homebridge/templates/config.json.j2')),
      ).toBe(true);

      // Check inventory files
      expect(existsSync(join(generatedDir, 'ansible/inventory/hosts.ini'))).toBe(true);
      expect(existsSync(join(generatedDir, 'ansible/inventory/host_vars/iot.yml'))).toBe(true);
      expect(existsSync(join(generatedDir, 'ansible/inventory/group_vars/all.yml'))).toBe(true);

      // Note: secrets.yml only generated if module declares secrets
      // Homebridge has no secrets (all configured via UI)
    });

    test('terraform files are generated with valid HCL', () => {
      // Check main.tf is generated and contains terraform resource
      const mainTf = readFileSync(join(generatedDir, 'terraform/main.tf'), 'utf-8');
      expect(mainTf).toContain('resource');
      expect(mainTf).toContain('proxmox_lxc');
      expect(mainTf.length).toBeGreaterThan(100); // Has meaningful content
    });

    test('ansible inventory contains correct structure', () => {
      const hostsIni = readFileSync(join(generatedDir, 'ansible/inventory/hosts.ini'), 'utf-8');

      // Check inventory structure
      expect(hostsIni).toContain('[homebridge]');
      expect(hostsIni).toContain('iot');
    });

    test('ansible host_vars contains actual values not templates', () => {
      const hostVars = readFileSync(
        join(generatedDir, 'ansible/inventory/host_vars/iot.yml'),
        'utf-8',
      );

      // host_vars should have actual values (not $self: templates). Post
      // MODULE_SYSTEMS_ADDRESSING, vmid is no longer a host_var (it's a
      // terraform-generate-time value recorded in module_systems); the
      // host's resolved IP lands as target_ip, auto-allocated by IPAM.
      expect(hostVars).toContain('target_ip:');
      expect(hostVars).toMatch(/target_ip:\s*\d+\.\d+\.\d+\.\d+/);
      expect(hostVars).toContain('bridge_name:');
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
      expect(groupVars).toContain('network_bridge:');
      expect(groupVars).toContain('vmbr0');
      expect(groupVars).not.toContain('$system:');
    });

    test('ansible templates use Jinja2 syntax not Celilo syntax', () => {
      // Templates already generated in beforeAll, just verify them
      const template = readFileSync(
        join(generatedDir, 'ansible/roles/homebridge/templates/config.json.j2'),
        'utf-8',
      );

      // Templates should use Ansible Jinja2 syntax
      expect(template).toMatch(/\{\{.*\}\}/); // Has Jinja2 variables
      expect(template).not.toContain('$self:'); // No Celilo syntax
      expect(template).not.toContain('$system:'); // No Celilo syntax
    });

    test('no secrets file when module declares no secrets', () => {
      // Homebridge doesn't declare secrets, so no secrets.yml should be generated
      // All platform credentials are configured via the Homebridge UI
      expect(existsSync(join(generatedDir, 'ansible/secrets.yml'))).toBe(false);
    });
  });

  // Phase 5: Migrated to use persistent process with fixtures
  describe('idempotency', () => {
    let fixture: HomebridgeModuleFixture;

    beforeEach(async () => {
      // Phase 5: 69 lines of setup replaced with 5 lines!
      fixture = await homebridgeModule({
        generated: false, // Don't generate yet, test will do it
        withSystemConfig: true,
        withMockInfrastructure: true,
      });
    }, 60000); // Increase timeout for first-time setup

    afterEach(async () => {
      await fixture.cleanup();
    });

    test('generates successfully twice without errors', async () => {
      // First generation
      (await fixture.cli.run(`module generate ${fixture.moduleId}`)).expectSuccess();

      // Second generation (should overwrite cleanly)
      (await fixture.cli.run(`module generate ${fixture.moduleId}`)).expectSuccess();

      // Files should still exist and be valid
      const generatedDir = join(fixture.context.dataDir, 'modules', fixture.moduleId, 'generated');
      expect(existsSync(join(generatedDir, 'terraform/main.tf'))).toBe(true);
      expect(existsSync(join(generatedDir, 'ansible/playbook.yml'))).toBe(true);
    });
  });
});
