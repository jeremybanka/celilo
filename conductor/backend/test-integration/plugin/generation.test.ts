import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { execSync } from 'node:child_process';
import { existsSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setupTestDatabaseFile } from '../../src/test-utils/database';

describe('Plugin Generation', () => {
	let dbPath: string;
	let dataDir: string;
	let cleanup: () => Promise<void>;
	let cli: string;
	const pluginPath = './test-fixtures/plugins/artifact-test';
	const pluginId = 'artifact-test';

	beforeEach(async () => {
		// Setup test database
		const testDb = await setupTestDatabaseFile();
		dbPath = testDb.path;
		cleanup = testDb.cleanup;

		// Data directory for plugin storage
		dataDir = `/tmp/conductor-test-${Date.now()}`;
		if (!existsSync(dataDir)) {
			mkdirSync(dataDir, { recursive: true });
		}

		// CLI with test database and data directory
		cli = `CONDUCTOR_DB_PATH="${dbPath}" CONDUCTOR_DATA_DIR="${dataDir}" bun run src/cli/index.ts`;

		// Run migrations
		execSync(`CONDUCTOR_DB_PATH="${dbPath}" bun run src/db/migrate.ts`, {
			stdio: 'pipe',
		});

		// Setup system config (required for generation)
		execSync(`${cli} system config set dns.primary 192.168.0.1`, {
			stdio: 'pipe',
		});
		execSync(`${cli} system config set dns.fallback "8.8.8.8 1.1.1.1"`, {
			stdio: 'pipe',
		});
		execSync(
			`${cli} system config set routing.internal_gateway 192.168.0.254`,
			{ stdio: 'pipe' },
		);
		execSync(
			`${cli} system config set proxmox.api_url "https://proxmox.example.com:8006/api2/json"`,
			{ stdio: 'pipe' },
		);
		execSync(`${cli} system config set proxmox.default_target_node pve`, {
			stdio: 'pipe',
		});
		execSync(
			`${cli} system config set proxmox.lxc_template "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst"`,
			{ stdio: 'pipe' },
		);
		execSync(`${cli} system config set network.dmz.bridge vmbr0`, {
			stdio: 'pipe',
		});
		execSync(`${cli} system config set network.dmz.vlan 10`, {
			stdio: 'pipe',
		});
		execSync(`${cli} system config set network.dmz.gateway 10.0.10.1`, {
			stdio: 'pipe',
		});
		execSync(`${cli} system config set network.dmz.subnet "10.0.10.0/24"`, {
			stdio: 'pipe',
		});
		execSync(
			`${cli} system config set ssh.public_key "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC... test@conductor"`,
			{ stdio: 'pipe' },
		);
		execSync(`${cli} system config set primary_domain example.com`, {
			stdio: 'pipe',
		});
		execSync(`${cli} system config set admin.email admin@example.com`, {
			stdio: 'pipe',
		});
		execSync(`${cli} system secret set proxmox.root_password test-password`, {
			stdio: 'pipe',
		});

		// Import and configure plugin
		execSync(`${cli} plugin import ${pluginPath}`, { stdio: 'pipe' });
		execSync(`${cli} plugin config set ${pluginId} hostname test-host`, {
			stdio: 'pipe',
		});
		execSync(
			`${cli} plugin config set ${pluginId} container_ip "10.0.10.100/24"`,
			{ stdio: 'pipe' },
		);

		// Note: artifact-test declares build artifacts but we don't run build
		// This allows us to test error handling
	});

	afterEach(async () => {
		// Cleanup data directory
		if (existsSync(dataDir)) {
			rmSync(dataDir, { recursive: true, force: true });
		}

		await cleanup();
	});

	describe('file generation', () => {
		test('fails when build not complete', () => {
			// artifact-test declares build artifacts, so generation requires build first
			try {
				execSync(`${cli} plugin generate ${pluginId}`, { stdio: 'pipe' });
				throw new Error('Expected command to fail');
			} catch (error: unknown) {
				const stderr = (error as { stderr: Buffer }).stderr.toString();
				expect(stderr).toContain('requires build step before generation');
			}
		});
	});


	describe('generation requirements', () => {
		test('requires plugin to be configured', () => {
			// Import unconfigured plugin
			execSync(`${cli} plugin remove ${pluginId}`, { stdio: 'pipe' });
			execSync(`${cli} plugin import ${pluginPath}`, { stdio: 'pipe' });

			// Generation should fail with clear error (missing config)
			expect(() => {
				execSync(`${cli} plugin generate ${pluginId}`, { stdio: 'pipe' });
			}).toThrow();
		});

		test('fails for non-existent plugin', () => {
			expect(() => {
				execSync(`${cli} plugin generate non-existent-plugin`, {
					stdio: 'pipe',
				});
			}).toThrow();
		});
	});
});
