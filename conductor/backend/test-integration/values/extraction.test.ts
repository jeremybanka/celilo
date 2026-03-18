import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { join } from 'node:path';
import {
	setupIntegrationTest,
	type IntegrationTestContext,
} from '../../src/test-utils/integration';
import { runCli } from '../../src/test-utils/cli';
import {
	extractTerraformValues,
	extractAnsibleValues,
	compareExtractedValues,
	formatValueMismatches,
	type ExtractedValues,
} from '../../src/test-utils/value-extractor';

describe('Value Extraction Testing', () => {
	let ctx: IntegrationTestContext;
	const pluginPath = './test-fixtures/plugins/homebridge';
	const pluginId = 'homebridge';

	const expectedValues: ExtractedValues = {
		terraform: {
			vmid: 2110,
			hostname: 'iot',
			ip: '192.168.0.110/24',
			gateway: '192.168.0.254',
			vlan: 192,
			cores: 1,
			memory: 1024,
			storage: 'datacenter',
			rootfs_size: '20G',
		},
		ansible: {
			dns_primary: '192.168.0.1',
			dns_fallback: '8.8.8.8 1.1.1.1',
			gateway: '192.168.0.254',
		},
	};

	beforeAll(async () => {
		ctx = await setupIntegrationTest();

		// Setup system config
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

	describe('terraform value extraction', () => {
		test('extracts correct values from main.tf', async () => {
			const terraformPath = join(
				ctx.dataDir,
				'plugins',
				pluginId,
				'generated',
				'terraform',
				'main.tf',
			);

			const extracted = await extractTerraformValues(terraformPath);

			expect(extracted.vmid).toBe(expectedValues.terraform.vmid);
			expect(extracted.hostname).toBe(expectedValues.terraform.hostname);
			expect(extracted.ip).toBe(expectedValues.terraform.ip);
			expect(extracted.gateway).toBe(expectedValues.terraform.gateway);
			expect(extracted.vlan).toBe(expectedValues.terraform.vlan);
			expect(extracted.cores).toBe(expectedValues.terraform.cores);
			expect(extracted.memory).toBe(expectedValues.terraform.memory);
			expect(extracted.storage).toBe(expectedValues.terraform.storage);
			expect(extracted.rootfs_size).toBe(expectedValues.terraform.rootfs_size);
		});
	});

	describe('ansible value extraction', () => {
		test('extracts correct values from group_vars/all.yml', async () => {
			const ansiblePath = join(
				ctx.dataDir,
				'plugins',
				pluginId,
				'generated',
				'ansible',
			);

			const extracted = await extractAnsibleValues(ansiblePath);

			expect(extracted.dns_primary).toBe(expectedValues.ansible.dns_primary);
			expect(extracted.dns_fallback).toBe(expectedValues.ansible.dns_fallback);
			expect(extracted.gateway).toBe(expectedValues.ansible.gateway);
		});
	});

	describe('comprehensive value comparison', () => {
		test('all values match expected configuration', async () => {
			const generatedDir = join(
				ctx.dataDir,
				'plugins',
				pluginId,
				'generated',
			);

			const comparison = await compareExtractedValues(generatedDir, expectedValues);

			if (!comparison.pass) {
				const report = formatValueMismatches(comparison);
				console.error('\nValue extraction comparison failed:\n');
				console.error(report);
				expect.fail(
					`Extracted values do not match expected values. See console for details.`,
				);
			}

			expect(comparison.pass).toBe(true);
		});
	});
});
