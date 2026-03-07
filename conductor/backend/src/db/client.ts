import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import * as schema from './schema';

/**
 * Database configuration
 */
interface DatabaseConfig {
  path: string;
  readonly?: boolean;
}

/**
 * Get default database path
 * Checks environment variable each time to support testing
 *
 * Note: We access process.env directly here instead of importing env
 * to avoid circular dependencies and to support test environments
 * that set CONDUCTOR_DB_PATH dynamically
 */
function getDefaultDbPath(): string {
  return process.env.CONDUCTOR_DB_PATH || './conductor.db';
}

/**
 * Create database client
 */
export function createDbClient(config?: Partial<DatabaseConfig>) {
  const dbPath = config?.path ?? getDefaultDbPath();
  const readonly = config?.readonly ?? false;

  const sqlite = new Database(dbPath, {
    readonly,
    create: true,
  });

  // Enable foreign keys
  sqlite.run('PRAGMA foreign_keys = ON');

  // Enable WAL mode for better concurrency
  if (!readonly) {
    sqlite.run('PRAGMA journal_mode = WAL');
  }

  return drizzle(sqlite, { schema });
}

/**
 * Global database instance (singleton)
 */
let dbInstance: ReturnType<typeof createDbClient> | null = null;
let dbPath: string | null = null;

/**
 * Get or create database instance
 *
 * Checks environment variable for path changes to support testing
 */
export function getDb() {
  const currentPath = getDefaultDbPath();

  // If path changed, close existing instance and create new one
  if (dbInstance && dbPath !== currentPath) {
    dbInstance.$client.close();
    dbInstance = null;
    dbPath = null;
  }

  if (!dbInstance) {
    dbInstance = createDbClient();
    dbPath = currentPath;
  }

  return dbInstance;
}

/**
 * Close database connection and reset singleton
 */
export function closeDb() {
  if (dbInstance) {
    dbInstance.$client.close();
    dbInstance = null;
    dbPath = null;
  }
}
