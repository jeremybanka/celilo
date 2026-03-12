/**
 * Integration tests for system init command
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
	setupIntegrationTest,
	type IntegrationTestContext,
} from '../../src/test-utils/integration';
import { runCli } from '../../src/test-utils/cli';

describe('System Init Command', () => {
	let ctx: IntegrationTestContext;

	beforeEach(async () => {
		ctx = await setupIntegrationTest();
	});

	afterEach(async () => {
		await ctx.cleanup();
	});

	test('initializes system with --accept-defaults', () => {
		const output = runCli(ctx.cli, 'system init --accept-defaults');

		expect(output).toContain('Initializing Conductor');
		expect(output).toContain('Proxmox configuration');
		expect(output).toContain('Network zones');
		expect(output).toContain('network settings auto-derived');
		expect(output).toContain('System initialization complete');
	});

	test('creates all required configuration keys', () => {
		runCli(ctx.cli, 'system init --accept-defaults');

		// Verify Proxmox config
		const proxmoxUrl = runCli(ctx.cli, 'system config get proxmox.api_url');
		expect(proxmoxUrl).toContain('https://proxmox.local:8006/api2/json');

		// Verify network zones
		const dmzSubnet = runCli(ctx.cli, 'system config get network.dmz.subnet');
		expect(dmzSubnet).toContain('10.0.10.0/24');

		const dmzGateway = runCli(ctx.cli, 'system config get network.dmz.gateway');
		expect(dmzGateway).toContain('10.0.10.1');
	});

	test('auto-derives gateway IPs from subnets', () => {
		runCli(ctx.cli, 'system init --accept-defaults');

		// Check all zone gateways
		const dmzGateway = runCli(ctx.cli, 'system config get network.dmz.gateway');
		expect(dmzGateway).toContain('10.0.10.1');

		const appGateway = runCli(ctx.cli, 'system config get network.app.gateway');
		expect(appGateway).toContain('10.0.20.1');

		const secureGateway = runCli(
			ctx.cli,
			'system config get network.secure.gateway',
		);
		expect(secureGateway).toContain('10.0.30.1');

		const internalGateway = runCli(
			ctx.cli,
			'system config get network.internal.gateway',
		);
		expect(internalGateway).toContain('192.168.0.1');
	});

	test('sets all network zone configuration', () => {
		runCli(ctx.cli, 'system init --accept-defaults');

		// DMZ zone
		expect(runCli(ctx.cli, 'system config get network.dmz.vlan')).toContain(
			'10',
		);
		expect(runCli(ctx.cli, 'system config get network.dmz.bridge')).toContain(
			'vmbr0',
		);

		// App zone
		expect(runCli(ctx.cli, 'system config get network.app.vlan')).toContain(
			'20',
		);
		expect(runCli(ctx.cli, 'system config get network.app.bridge')).toContain(
			'vmbr0',
		);

		// Secure zone
		expect(
			runCli(ctx.cli, 'system config get network.secure.vlan'),
		).toContain('30');
		expect(
			runCli(ctx.cli, 'system config get network.secure.bridge'),
		).toContain('vmbr0');

		// Internal zone (different bridge)
		expect(
			runCli(ctx.cli, 'system config get network.internal.vlan'),
		).toContain('192');
		expect(
			runCli(ctx.cli, 'system config get network.internal.bridge'),
		).toContain('vmbr1');
	});

	test('sets system-wide configuration', () => {
		runCli(ctx.cli, 'system init --accept-defaults');

		expect(runCli(ctx.cli, 'system config get primary_domain')).toContain(
			'homelab.local',
		);
		expect(runCli(ctx.cli, 'system config get admin.email')).toContain(
			'admin@homelab.local',
		);
		expect(runCli(ctx.cli, 'system config get dns.primary')).toContain(
			'1.1.1.1',
		);
		expect(runCli(ctx.cli, 'system config get dns.fallback')).toContain(
			'8.8.8.8',
		);
	});

	test('warns about existing configuration on re-init', () => {
		// First init
		runCli(ctx.cli, 'system init --accept-defaults');

		// Second init should not prompt (auto-skip in non-interactive mode)
		const output = runCli(ctx.cli, 'system init --accept-defaults');
		expect(output).toContain('System initialization cancelled');
	});

	test('detects SSH key if available', () => {
		runCli(ctx.cli, 'system init --accept-defaults');

		const sshKeyOutput = runCli(ctx.cli, 'system config get ssh.public_key');

		// SSH key should either be detected (contains ssh-) or not set
		// We can't guarantee a key exists in CI, so just check it doesn't error
		expect(sshKeyOutput).not.toContain('Error');
	});
});
