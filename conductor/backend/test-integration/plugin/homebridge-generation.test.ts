import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	setupIntegrationTest,
	type IntegrationTestContext,
} from '../../src/test-utils/integration';
import { runCli } from '../../src/test-utils/cli';

describe('Homebridge Plugin - Full Generation Workflow', () => {
	let ctx: IntegrationTestContext;
	const pluginPath = './test-fixtures/plugins/homebridge';
	const pluginId = 'homebridge';

	// Shared setup for read-only file generation tests
	describe('file generation (read-only)', () => {
		let generatedDir: string;

		beforeAll(async () => {
			ctx = await setupIntegrationTest();

			// Setup system config (required for generation)
			runCli(ctx.cli, 'system config set dns.primary 192.168.0.1');
			runCli(ctx.cli, 'system config set dns.fallback "8.8.8.8 1.1.1.1"');
			runCli(ctx.cli, 'system config set routing.internal_gateway 192.168.0.254');
			runCli(ctx.cli, 'system config set proxmox.api_url "https://proxmox.example.com:8006/api2/json"');
			runCli(ctx.cli, 'system config set proxmox.default_target_node pve');
			runCli(ctx.cli, 'system config set proxmox.lxc_template "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst"');
			runCli(ctx.cli, 'system config set network.bridge vmbr0');
			runCli(ctx.cli, 'system config set network.dmz.vlan 10');
			runCli(ctx.cli, 'system config set network.dmz.gateway 10.0.10.1');
			runCli(ctx.cli, 'system config set network.dmz.subnet "10.0.10.0/24"');
			runCli(ctx.cli, 'system config set ssh.public_key "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC... test@conductor"');
			runCli(ctx.cli, 'system config set primary_domain example.com');
			runCli(ctx.cli, 'system config set admin.email admin@example.com');
			runCli(ctx.cli, 'system secret set proxmox.root_password test-password');
			runCli(ctx.cli, 'system secret set proxmox.api_token_id root@pam\!terraform');
			runCli(ctx.cli, 'system secret set proxmox.api_token_secret test-token-secret');

			// Import plugin
			runCli(ctx.cli, `plugin import ${pluginPath}`);

			// Configure plugin
			runCli(ctx.cli, `plugin config set ${pluginId} vmid 2110`);
			runCli(ctx.cli, `plugin config set ${pluginId} target_node pve`);
			runCli(ctx.cli, `plugin config set ${pluginId} hostname iot`);
			runCli(ctx.cli, `plugin config set ${pluginId} container_ip "192.168.0.110/24"`);
			runCli(ctx.cli, `plugin config set ${pluginId} gateway 192.168.0.254`);
			runCli(ctx.cli, `plugin config set ${pluginId} vlan 192`);
			runCli(ctx.cli, `plugin config set ${pluginId} bridge_name "Home Bridge"`);
			runCli(ctx.cli, `plugin config set ${pluginId} bridge_username "0E:21:4A:BC:DE:F0"`);
			runCli(ctx.cli, `plugin config set ${pluginId} bridge_pin "031-45-154"`);
			runCli(ctx.cli, `plugin config set ${pluginId} cores 1`);
			runCli(ctx.cli, `plugin config set ${pluginId} memory 1024`);
			runCli(ctx.cli, `plugin config set ${pluginId} storage datacenter`);
			runCli(ctx.cli, `plugin config set ${pluginId} rootfs_size 20G`);
			runCli(ctx.cli, `plugin config set ${pluginId} bridge_port 51826`);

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

			// Check terraform files
			expect(existsSync(join(generatedDir, 'terraform/main.tf'))).toBe(true);
			expect(existsSync(join(generatedDir, 'terraform/variables.tf'))).toBe(
				true,
			);
			expect(existsSync(join(generatedDir, 'terraform/outputs.tf'))).toBe(
				true,
			);

			// Check ansible files
			expect(existsSync(join(generatedDir, 'ansible/playbook.yml'))).toBe(
				true,
			);
			expect(
				existsSync(
					join(generatedDir, 'ansible/roles/homebridge/tasks/main.yml'),
				),
			).toBe(true);
			expect(
				existsSync(
					join(generatedDir, 'ansible/roles/homebridge/handlers/main.yml'),
				),
			).toBe(true);
			expect(
				existsSync(
					join(
						generatedDir,
						'ansible/roles/homebridge/templates/config.json.j2',
					),
				),
			).toBe(true);

			// Check inventory files
			expect(
				existsSync(join(generatedDir, 'ansible/inventory/hosts.ini')),
			).toBe(true);
			expect(
				existsSync(join(generatedDir, 'ansible/inventory/host_vars/iot.yml')),
			).toBe(true);
			expect(
				existsSync(join(generatedDir, 'ansible/inventory/group_vars/all.yml')),
			).toBe(true);

			// Note: secrets.yml only generated if plugin declares secrets
			// Homebridge has no secrets (all configured via UI)
		});

		test('terraform files are generated with valid HCL', () => {
			// Check main.tf is generated and contains terraform resource
			const mainTf = readFileSync(
				join(generatedDir, 'terraform/main.tf'),
				'utf-8',
			);
			expect(mainTf).toContain('resource');
			expect(mainTf).toContain('proxmox_lxc');
			expect(mainTf.length).toBeGreaterThan(100); // Has meaningful content
		});

		test('ansible inventory contains correct structure', () => {
			const hostsIni = readFileSync(
				join(generatedDir, 'ansible/inventory/hosts.ini'),
				'utf-8',
			);

			// Check inventory structure
			expect(hostsIni).toContain('[homebridge]');
			expect(hostsIni).toContain('iot');
		});

		test('ansible host_vars contains actual values not templates', () => {
			const hostVars = readFileSync(
				join(generatedDir, 'ansible/inventory/host_vars/iot.yml'),
				'utf-8',
			);

			// host_vars should have actual values (not $self: templates)
			expect(hostVars).toContain('vmid:');
			expect(hostVars).toContain('2110');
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
			expect(groupVars).toContain('routing_internal_gateway:');
			expect(groupVars).toContain('192.168.0.254');
			expect(groupVars).not.toContain('$system:');
		});

		test('ansible templates use Jinja2 syntax not Conductor syntax', () => {
			runCli(ctx.cli, `plugin generate ${pluginId}`);

			const generatedDir = join(ctx.dataDir, 'plugins', pluginId, 'generated');
			const template = readFileSync(
				join(generatedDir, 'ansible/roles/homebridge/templates/config.json.j2'),
				'utf-8',
			);

			// Templates should use Ansible Jinja2 syntax
			expect(template).toMatch(/\{\{.*\}\}/); // Has Jinja2 variables
			expect(template).not.toContain('$self:'); // No Conductor syntax
			expect(template).not.toContain('$system:'); // No Conductor syntax
		});

		test('no secrets file when plugin declares no secrets', () => {
			// Homebridge doesn't declare secrets, so no secrets.yml should be generated
			// All platform credentials are configured via the Homebridge UI
			expect(existsSync(join(generatedDir, 'ansible/secrets.yml'))).toBe(false);
		});
	});

	describe('idempotency', () => {
		beforeEach(async () => {
			ctx = await setupIntegrationTest();

			// Setup system config
			runCli(ctx.cli, 'system config set dns.primary 192.168.0.1');
			runCli(ctx.cli, 'system config set dns.fallback "8.8.8.8 1.1.1.1"');
			runCli(ctx.cli, 'system config set routing.internal_gateway 192.168.0.254');
			runCli(ctx.cli, 'system config set proxmox.api_url "https://proxmox.example.com:8006/api2/json"');
			runCli(ctx.cli, 'system config set proxmox.default_target_node pve');
			runCli(ctx.cli, 'system config set proxmox.lxc_template "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst"');
			runCli(ctx.cli, 'system config set network.bridge vmbr0');
			runCli(ctx.cli, 'system config set network.dmz.vlan 10');
			runCli(ctx.cli, 'system config set network.dmz.gateway 10.0.10.1');
			runCli(ctx.cli, 'system config set network.dmz.subnet "10.0.10.0/24"');
			runCli(ctx.cli, 'system config set ssh.public_key "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC... test@conductor"');
			runCli(ctx.cli, 'system config set primary_domain example.com');
			runCli(ctx.cli, 'system config set admin.email admin@example.com');
			runCli(ctx.cli, 'system secret set proxmox.root_password test-password');
			runCli(ctx.cli, 'system secret set proxmox.api_token_id root@pam\!terraform');
			runCli(ctx.cli, 'system secret set proxmox.api_token_secret test-token-secret');

			// Import and configure plugin
			runCli(ctx.cli, `plugin import ${pluginPath}`);
			runCli(ctx.cli, `plugin config set ${pluginId} vmid 2110`);
			runCli(ctx.cli, `plugin config set ${pluginId} target_node pve`);
			runCli(ctx.cli, `plugin config set ${pluginId} hostname iot`);
			runCli(ctx.cli, `plugin config set ${pluginId} container_ip "192.168.0.110/24"`);
			runCli(ctx.cli, `plugin config set ${pluginId} gateway 192.168.0.254`);
			runCli(ctx.cli, `plugin config set ${pluginId} vlan 192`);
			runCli(ctx.cli, `plugin config set ${pluginId} bridge_name "Home Bridge"`);
			runCli(ctx.cli, `plugin config set ${pluginId} bridge_username "0E:21:4A:BC:DE:F0"`);
			runCli(ctx.cli, `plugin config set ${pluginId} bridge_pin "031-45-154"`);
			runCli(ctx.cli, `plugin config set ${pluginId} cores 1`);
			runCli(ctx.cli, `plugin config set ${pluginId} memory 1024`);
			runCli(ctx.cli, `plugin config set ${pluginId} storage datacenter`);
			runCli(ctx.cli, `plugin config set ${pluginId} rootfs_size 20G`);
			runCli(ctx.cli, `plugin config set ${pluginId} bridge_port 51826`);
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
			expect(existsSync(join(generatedDir, 'terraform/main.tf'))).toBe(true);
			expect(existsSync(join(generatedDir, 'ansible/playbook.yml'))).toBe(
				true,
			);
		});
	});
});
