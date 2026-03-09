import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { execSync } from 'node:child_process';
import { existsSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setupTestDatabaseFile } from '../../src/test-utils/database';

describe('Path Handling with Spaces', () => {
	let dbPath: string;
	let dataDir: string;
	let cleanup: () => Promise<void>;
	let cli: string;
	const pluginPath = 'test-fixtures/paths-with-spaces/test plugin';
	const pluginId = 'test-plugin';
	const packagePath = '/tmp/conductor/test-plugin-spaces.netapp';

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

		// Create /tmp/conductor directory
		const tmpConductor = '/tmp/conductor';
		if (!existsSync(tmpConductor)) {
			mkdirSync(tmpConductor, { recursive: true });
		}

		// CLI with test database and data directory
		cli = `CONDUCTOR_DB_PATH="${dbPath}" CONDUCTOR_DATA_DIR="${dataDir}" bun run src/cli/index.ts`;

		// Run migrations
		execSync(`CONDUCTOR_DB_PATH="${dbPath}" bun run src/db/migrate.ts`, {
			stdio: 'pipe',
		});

		// Setup system config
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

		// Clean up any existing test package
		if (existsSync(packagePath)) {
			rmSync(packagePath);
		}
	});

	afterEach(async () => {
		// Cleanup data directory
		if (existsSync(dataDir)) {
			rmSync(dataDir, { recursive: true, force: true });
		}

		// Cleanup test package
		if (existsSync(packagePath)) {
			rmSync(packagePath);
		}

		await cleanup();
	});

	describe('import from path with spaces', () => {
		test('imports plugin from path with spaces', () => {
			const output = execSync(`${cli} plugin import "${pluginPath}"`, {
				encoding: 'utf-8',
				stdio: 'pipe',
			});

			expect(output).toContain(pluginId);
		});

		test('lists imported plugin', () => {
			execSync(`${cli} plugin import "${pluginPath}"`, { stdio: 'pipe' });

			const listOutput = execSync(`${cli} plugin list`, {
				encoding: 'utf-8',
				stdio: 'pipe',
			});

			expect(listOutput).toContain(pluginId);
		});
	});

	describe('configuration with spaces in path', () => {
		beforeEach(() => {
			execSync(`${cli} plugin import "${pluginPath}"`, { stdio: 'pipe' });
		});

		test('configures plugin imported from path with spaces', () => {
			execSync(`${cli} plugin config set ${pluginId} hostname test-app`, {
				stdio: 'pipe',
			});
			execSync(
				`${cli} plugin config set ${pluginId} container_ip "10.0.20.200/24"`,
				{ stdio: 'pipe' },
			);

			const output = execSync(`${cli} plugin config get ${pluginId}`, {
				encoding: 'utf-8',
				stdio: 'pipe',
			});

			expect(output).toContain('hostname');
			expect(output).toContain('container_ip');
		});
	});

	describe('generation with spaces in path', () => {
		beforeEach(() => {
			execSync(`${cli} plugin import "${pluginPath}"`, { stdio: 'pipe' });
			execSync(`${cli} plugin config set ${pluginId} hostname test-app`, {
				stdio: 'pipe',
			});
			execSync(
				`${cli} plugin config set ${pluginId} container_ip "10.0.20.200/24"`,
				{ stdio: 'pipe' },
			);
		});

		test('generation fails gracefully (no templates)', () => {
			// This plugin has no templates, so generation should fail
			// but it should fail gracefully without crashing
			expect(() => {
				execSync(`${cli} plugin generate ${pluginId}`, { stdio: 'pipe' });
			}).toThrow();
		});
	});

	describe('packaging with spaces in path', () => {
		beforeEach(() => {
			execSync(`${cli} plugin import "${pluginPath}"`, { stdio: 'pipe' });
		});

		test('packages plugin from stored path', () => {
			// Get stored plugin path
			const storedPath = execSync(
				`sqlite3 ${dbPath} "SELECT source_path FROM plugins WHERE id='${pluginId}';"`,
				{ encoding: 'utf-8', stdio: 'pipe' },
			).trim();

			execSync(`${cli} package "${storedPath}" --output "${packagePath}"`, {
				stdio: 'pipe',
			});

			expect(existsSync(packagePath)).toBe(true);
		});

		test('packages plugin using source path directly', () => {
			const output = execSync(
				`${cli} package "${pluginPath}" --output "${packagePath}"`,
				{
					encoding: 'utf-8',
					stdio: 'pipe',
				},
			);

			expect(output).toContain('test-plugin-spaces.netapp');
			expect(existsSync(packagePath)).toBe(true);
		});

		test('re-imports from package', () => {
			// Package using original path
			execSync(`${cli} package "${pluginPath}" --output "${packagePath}"`, {
				stdio: 'pipe',
			});

			// Remove
			execSync(`${cli} plugin remove ${pluginId}`, { stdio: 'pipe' });

			// Re-import
			execSync(`${cli} plugin import "${packagePath}"`, { stdio: 'pipe' });

			const listOutput = execSync(`${cli} plugin list`, {
				encoding: 'utf-8',
				stdio: 'pipe',
			});

			expect(listOutput).toContain(pluginId);
		});
	});

	describe('removal with spaces in path', () => {
		beforeEach(() => {
			execSync(`${cli} plugin import "${pluginPath}"`, { stdio: 'pipe' });
		});

		test('removes plugin imported from path with spaces', () => {
			execSync(`${cli} plugin remove ${pluginId}`, { stdio: 'pipe' });

			const listOutput = execSync(`${cli} plugin list`, {
				encoding: 'utf-8',
				stdio: 'pipe',
			});

			expect(listOutput).not.toContain(pluginId);
		});
	});
});
