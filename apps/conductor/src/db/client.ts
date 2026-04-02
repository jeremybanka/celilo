import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import { getDbPath } from '../config/paths';
import * as schema from './schema';

/**
 * Database configuration
 */
interface DatabaseConfig {
  path: string;
  readonly?: boolean;
}

/**
 * Find migrations folder relative to current working directory
 */
export function findMigrationsFolder(): string {
  // Get directory of current file (works in both Bun and Node/vitest)
  const currentDir = dirname(fileURLToPath(import.meta.url));

  // Try common locations
  const candidates = [
    './drizzle', // Running from backend directory
    './backend/drizzle', // Running from conductor directory
    join(process.cwd(), 'drizzle'), // Absolute from backend
    join(process.cwd(), 'backend', 'drizzle'), // Absolute from conductor
    join(currentDir, '../../drizzle'), // Relative to this file
  ];

  for (const candidate of candidates) {
    const metaPath = join(candidate, 'meta', '_journal.json');
    if (existsSync(metaPath)) {
      return candidate;
    }
  }

  throw new Error(`Could not find drizzle migrations folder. Tried: ${candidates.join(', ')}`);
}

/**
 * Check if database needs initialization (tables don't exist)
 */
function needsMigration(sqlite: Database): boolean {
  try {
    // Check if the modules table exists at all (new database)
    const result = sqlite
      .query("SELECT name FROM sqlite_master WHERE type='table' AND name='modules'")
      .get();
    if (!result) return true; // New database — run full migrations

    // Existing database — apply incremental schema updates
    // Each ALTER TABLE is wrapped in try/catch (no-op if column already exists)
    const alterStatements = [
      'ALTER TABLE capabilities ADD zones text',
      'ALTER TABLE machines ADD earmarked_module text',
      'ALTER TABLE web_routes ADD subdomain text',
    ];

    for (const stmt of alterStatements) {
      try {
        sqlite.exec(stmt);
      } catch {
        // Column already exists — fine
      }
    }

    return false; // Schema is up to date
  } catch {
    return true;
  }
}

/**
 * Create database client and run migrations if needed
 */
export function createDbClient(config?: Partial<DatabaseConfig>) {
  const dbPath = config?.path ?? getDbPath();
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

  const db = drizzle(sqlite, { schema });

  // Auto-run migrations if database is new
  if (!readonly && needsMigration(sqlite)) {
    try {
      const migrationsFolder = findMigrationsFolder();
      migrate(db, { migrationsFolder });
      console.log('Database initialized with migrations');
    } catch (error) {
      console.error('Failed to run migrations:', error);
      throw error;
    }
  }

  return db;
}

/**
 * Conductor database client type
 * Convenience type to avoid repeating ReturnType<typeof createDbClient>
 */
export type DbClient = ReturnType<typeof createDbClient>;

/**
 * Global database instance (singleton)
 */
let dbInstance: DbClient | null = null;
let dbPath: string | null = null;

/**
 * Get or create database instance
 *
 * Checks environment variable for path changes to support testing
 */
export function getDb() {
  const currentPath = getDbPath();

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
