import { existsSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import { type DbClient, createDbClient, findMigrationsFolder } from '../db/client';

// `findMigrationsFolder` is imported from db/client rather than redefined here.
// This file used to carry its own copy, and the copy had drifted: it listed
// only CWD-RELATIVE candidates (`./drizzle`, `process.cwd()/drizzle`, …) and was
// missing the `join(currentDir, '../../drizzle')` fallback that resolves
// relative to the source file.
//
// The effect was invisible from `apps/celilo` and total from the repo root —
// which is where CLAUDE.md says to run the gate. Every suite using
// setupTestDatabase threw here, left `db` unassigned, and then failed again in
// its own afterEach on `db.$client`, so one missing path candidate presented as
// hundreds of unrelated-looking assertion failures (celilo: 668 across the
// repo, 341 in apps/celilo/src alone).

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

  // Find and run migrations
  const migrationsFolder = findMigrationsFolder();
  await migrate(db, { migrationsFolder });

  return db;
}

/**
 * Cleanup test database
 *
 * @param db - Database client to close
 * @param testDbPath - Path to test database file to delete
 */
export async function cleanupTestDatabase(db: DbClient, testDbPath: string) {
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
 * @param prefix - Optional prefix for the database file (defaults to 'test-celilo')
 * @returns Unique database file path
 */
export function generateTestDbPath(prefix = 'test-celilo'): string {
  return `./${prefix}-${Date.now()}-${Math.random()}.db`;
}
