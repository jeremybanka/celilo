import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import {
	setupIntegrationTest,
	type IntegrationTestContext,
} from '../../src/test-utils/integration';
import { runCli } from '../../src/test-utils/cli';
import { compareDirectories, formatDifferences } from '../../src/test-utils/golden-diff';

describe('Golden File Comparison', () => {
	let ctx: IntegrationTestContext;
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
		runCli(
			ctx.cli,
			`plugin config set ${pluginId} container_ip "192.168.0.110/24"`,
		);
		runCli(ctx.cli, `plugin config set ${pluginId} gateway 192.168.0.254`);
		runCli(ctx.cli, `plugin config set ${pluginId} vlan 192`);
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
	});

	afterAll(async () => {
		await ctx.cleanup();
	});

	describe('homebridge golden files', () => {
		test('generated output matches golden reference', async () => {
			const generatedDir = join(
				ctx.dataDir,
				'plugins',
				pluginId,
				'generated',
			);
			const goldenDir = join(
				process.cwd(),
				'test-fixtures',
				'golden',
				pluginId,
			);

			const comparison = await compareDirectories(goldenDir, generatedDir, {
				excludePatterns: ['ansible/secrets.yml'], // Encrypted file with random IV/auth tag
			});

			if (!comparison.pass) {
				const report = formatDifferences(comparison.differences);
				console.error('\nGolden file comparison failed:\n');
				console.error(report);
			}

			expect(comparison.pass).toBe(true);
		});

		test('generated Terraform is valid', async () => {
			const generatedDir = join(
				ctx.dataDir,
				'plugins',
				pluginId,
				'generated',
			);
			const terraformDir = join(generatedDir, 'terraform');

			if (!existsSync(terraformDir)) {
				// Plugin doesn't use Terraform, skip test
				return;
			}

			// Run terraform init
			const initProc = Bun.spawnSync(['terraform', 'init', '-backend=false'], {
				cwd: terraformDir,
				stdout: 'pipe',
				stderr: 'pipe',
			});

			if (!initProc.success) {
				console.error('terraform init failed:');
				console.error(initProc.stderr.toString());
			}
			expect(initProc.success).toBe(true);

			// Run terraform validate
			const validateProc = Bun.spawnSync(['terraform', 'validate'], {
				cwd: terraformDir,
				stdout: 'pipe',
				stderr: 'pipe',
			});

			if (!validateProc.success) {
				console.error('terraform validate failed:');
				console.error(validateProc.stderr.toString());
			}
			expect(validateProc.success).toBe(true);
		});
	});
});
