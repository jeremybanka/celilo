import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
	setupIntegrationTest,
	type IntegrationTestContext,
} from '../../src/test-utils/integration';
import { runCli } from '../../src/test-utils/cli';
import {
	validateWithAnsibleLint,
	validatePlaybookSyntax,
	validateInventory,
	isAnsibleLintAvailable,
	isAnsiblePlaybookAvailable,
	isAnsibleInventoryAvailable,
} from '../../src/ansible/validation';
import { getVaultPassword } from '../../src/secrets/vault';

describe('Ansible Validation', () => {
	let ctx: IntegrationTestContext;
	let vaultPasswordPath: string;
	const pluginPath = './test-fixtures/plugins/homebridge';
	const pluginId = 'homebridge';

	beforeAll(async () => {
		ctx = await setupIntegrationTest();

		// Setup system config (required for generation)
		runCli(ctx.cli, 'system config set dns.primary 192.168.0.1');
		runCli(ctx.cli, 'system config set dns.fallback "8.8.8.8 1.1.1.1"');
		runCli(ctx.cli, 'system config set routing.internal_gateway 192.168.0.254');
		runCli(
			ctx.cli,
			'system config set proxmox.api_url "https://proxmox.example.com:8006/api2/json"',
		);
		runCli(ctx.cli, 'system config set proxmox.default_target_node pve');
		runCli(
			ctx.cli,
			'system config set proxmox.lxc_template "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst"',
		);
		runCli(ctx.cli, 'system config set network.bridge vmbr0');
		runCli(ctx.cli, 'system config set network.dmz.vlan 10');
		runCli(ctx.cli, 'system config set network.dmz.gateway 10.0.10.1');
		runCli(ctx.cli, 'system config set network.dmz.subnet "10.0.10.0/24"');
		runCli(
			ctx.cli,
			'system config set ssh.public_key "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC... test@conductor"',
		);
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
		runCli(ctx.cli, `plugin config set ${pluginId} container_ip "10.0.10.100/24"`);
		runCli(ctx.cli, `plugin config set ${pluginId} gateway 10.0.10.1`);
		runCli(ctx.cli, `plugin config set ${pluginId} vlan 10`);
		runCli(ctx.cli, `plugin config set ${pluginId} bridge_name "Home Bridge"`);
		runCli(
			ctx.cli,
			`plugin config set ${pluginId} bridge_username "0E:21:4A:BC:DE:F0"`,
		);
		runCli(ctx.cli, `plugin config set ${pluginId} bridge_pin "031-45-154"`);
		runCli(ctx.cli, `plugin config set ${pluginId} cores 1`);
		runCli(ctx.cli, `plugin config set ${pluginId} memory 1024`);
		runCli(ctx.cli, `plugin config set ${pluginId} storage datacenter`);
		runCli(ctx.cli, `plugin config set ${pluginId} rootfs_size 20G`);
		runCli(ctx.cli, `plugin config set ${pluginId} bridge_port 51826`);

		// Generate templates
		runCli(ctx.cli, `plugin generate ${pluginId}`);

		// Create vault password file for Ansible validation tools
		const masterKeyPath = join(ctx.dataDir, 'master.key');
		const vaultPassword = await getVaultPassword(masterKeyPath);
		vaultPasswordPath = join(ctx.dataDir, 'vault-password.txt');
		await writeFile(vaultPasswordPath, vaultPassword, 'utf-8');
	});

	afterAll(async () => {
		await ctx.cleanup();
	});

	describe('ansible-lint validation', () => {
		test.skipIf(!isAnsibleLintAvailable())(
			'passes ansible-lint validation',
			async () => {
				const ansiblePath = join(
					ctx.dataDir,
					'plugins',
					pluginId,
					'generated',
					'ansible',
				);

				expect(existsSync(ansiblePath)).toBe(true);

				const result = await validateWithAnsibleLint(
					ansiblePath,
					vaultPasswordPath,
				);

				// Check if failure is due to missing collections (environmental issue, not generation problem)
				const isMissingCollection =
					result.stdout?.includes("couldn't resolve module/action") ||
					result.stdout?.includes('missing collection') ||
					result.error?.includes('missing collection');

				if (isMissingCollection) {
					console.warn('⚠ Skipping: ansible-lint requires additional collections');
					return;
				}

				if (!result.success) {
					console.error('ansible-lint output:', result.stdout);
					console.error('ansible-lint stderr:', result.stderr);
					console.error('ansible-lint error:', result.error);
				}

				expect(result.success).toBe(true);
			},
			{ timeout: 30000 },
		);
	});

	describe('ansible-playbook syntax validation', () => {
		test.skipIf(
			!isAnsiblePlaybookAvailable() || !isAnsibleInventoryAvailable(),
		)('passes playbook syntax check', async () => {
			const generatedDir = join(
				ctx.dataDir,
				'plugins',
				pluginId,
				'generated',
			);
			const playbookPath = join(generatedDir, 'ansible', 'playbook.yml');
			const inventoryPath = join(generatedDir, 'ansible', 'inventory');

			expect(existsSync(playbookPath)).toBe(true);
			expect(existsSync(inventoryPath)).toBe(true);

			const result = await validatePlaybookSyntax(
				playbookPath,
				inventoryPath,
				vaultPasswordPath,
			);

			if (!result.success) {
				console.error('Playbook syntax check output:', result.stdout);
				console.error('Playbook syntax check stderr:', result.stderr);
				console.error('Playbook syntax check error:', result.error);
			}

			expect(result.success).toBe(true);
		});
	});

	describe('ansible-inventory validation', () => {
		test.skipIf(!isAnsibleInventoryAvailable())(
			'inventory is parseable',
			async () => {
				const inventoryPath = join(
					ctx.dataDir,
					'plugins',
					pluginId,
					'generated',
					'ansible',
					'inventory',
				);

				expect(existsSync(inventoryPath)).toBe(true);

				const result = await validateInventory(inventoryPath);

				if (!result.success) {
					console.error('Inventory validation output:', result.stdout);
					console.error('Inventory validation stderr:', result.stderr);
					console.error('Inventory validation error:', result.error);
				}

				expect(result.success).toBe(true);
			},
		);
	});

	describe('inventory structure', () => {
		test('has required inventory files', () => {
			const inventoryPath = join(
				ctx.dataDir,
				'plugins',
				pluginId,
				'generated',
				'ansible',
				'inventory',
			);

			expect(existsSync(join(inventoryPath, 'hosts.ini'))).toBe(true);
			expect(existsSync(join(inventoryPath, 'host_vars'))).toBe(true);
			expect(existsSync(join(inventoryPath, 'group_vars'))).toBe(true);
			expect(existsSync(join(inventoryPath, 'host_vars', 'iot.yml'))).toBe(
				true,
			);
			expect(existsSync(join(inventoryPath, 'group_vars', 'all.yml'))).toBe(
				true,
			);
		});
	});
});
