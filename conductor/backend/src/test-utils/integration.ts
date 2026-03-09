import { execSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setupTestDatabaseFile } from './database';

/**
 * Integration test context with isolated database and data directory
 */
export interface IntegrationTestContext {
	/** Path to test database file */
	dbPath: string;
	/** Path to test data directory */
	dataDir: string;
	/** CLI command prefix with environment variables */
	cli: string;
	/** Cleanup function (closes DB and removes temp directories) */
	cleanup: () => Promise<void>;
}

/**
 * Setup complete integration test environment
 *
 * Creates:
 * - Isolated test database (file-based for CLI access)
 * - Isolated data directory
 * - Runs migrations
 * - Returns CLI command prefix with proper env vars
 *
 * @returns Integration test context with cleanup function
 *
 * @example
 * ```typescript
 * let ctx: IntegrationTestContext;
 *
 * beforeEach(async () => {
 *   ctx = await setupIntegrationTest();
 * });
 *
 * afterEach(async () => {
 *   await ctx.cleanup();
 * });
 *
 * test('my test', () => {
 *   const output = runCli(ctx.cli, 'system config get');
 *   expect(output).toContain('...');
 * });
 * ```
 */
export async function setupIntegrationTest(): Promise<IntegrationTestContext> {
	// Setup isolated database
	const testDb = await setupTestDatabaseFile();
	const dbPath = testDb.path;
	const dbCleanup = testDb.cleanup;

	// Setup isolated data directory (use mkdtemp to avoid timestamp collisions in parallel tests)
	const dataDir = await mkdtemp(join(tmpdir(), 'conductor-test-'));

	// CLI with isolated environment
	const cli = `CONDUCTOR_DB_PATH="${dbPath}" CONDUCTOR_DATA_DIR="${dataDir}" bun run src/cli/index.ts`;

	// Run migrations (disconnect stdin to prevent hanging on prompts)
	execSync(`CONDUCTOR_DB_PATH="${dbPath}" bun run src/db/migrate.ts`, {
		stdio: ['ignore', 'pipe', 'pipe'],
	});

	// Unified cleanup function
	const cleanup = async () => {
		// Cleanup data directory
		if (existsSync(dataDir)) {
			rmSync(dataDir, { recursive: true, force: true });
		}

		// Cleanup database
		await dbCleanup();
	};

	return {
		dbPath,
		dataDir,
		cli,
		cleanup,
	};
}
