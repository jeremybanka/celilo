import { existsSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import { createDbClient } from '../db/client';

/**
 * Setup test database with real migrations
 *
 * This helper ensures tests use the same schema as production by running
 * actual migrations instead of manual CREATE TABLE statements.
 *
 * Benefits:
 * - Single source of truth for schema
 * - Tests automatically use latest schema
 * - Validates migration correctness
 *
 * @param testDbPath - Path to test database file
 * @returns Database client instance
 */
export async function setupTestDatabase(testDbPath: string) {
  // Create database client
  const db = createDbClient({ path: testDbPath });

  // Run real migrations
  await migrate(db, { migrationsFolder: './drizzle' });

  return db;
}

/**
 * Cleanup test database
 *
 * @param db - Database client to close
 * @param testDbPath - Path to test database file to delete
 */
export async function cleanupTestDatabase(
  db: ReturnType<typeof createDbClient>,
  testDbPath: string,
) {
  // Close database connection
  db.$client.close();

  // Delete test database file
  if (existsSync(testDbPath)) {
    await unlink(testDbPath);
  }

  // Also delete WAL and SHM files if they exist
  const walPath = `${testDbPath}-wal`;
  const shmPath = `${testDbPath}-shm`;

  if (existsSync(walPath)) {
    await unlink(walPath);
  }

  if (existsSync(shmPath)) {
    await unlink(shmPath);
  }
}

/**
 * Generate unique test database path
 *
 * @param prefix - Optional prefix for the database file (defaults to 'test-conductor')
 * @returns Unique database file path
 */
export function generateTestDbPath(prefix = 'test-conductor'): string {
  return `./${prefix}-${Date.now()}-${Math.random()}.db`;
}
