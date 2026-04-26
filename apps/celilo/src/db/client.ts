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
  // Get directory of current file
  const currentDir = dirname(fileURLToPath(import.meta.url));

  // Try common locations
  const candidates = [
    './drizzle', // Running from backend directory
    './backend/drizzle', // Running from celilo directory
    join(process.cwd(), 'drizzle'), // Absolute from backend
    join(process.cwd(), 'backend', 'drizzle'), // Absolute from celilo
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
    // Each statement is wrapped in try/catch (no-op if already applied)
    const alterStatements = [
      'ALTER TABLE capabilities ADD zones text',
      'ALTER TABLE machines ADD earmarked_module text',
      // web_routes' subdomain/custom_domain columns were folded into a
      // single `hostname` field by migration 0004. Don't re-add them
      // here — the migration drops and recreates the table.
      // Backup system tables (Phase 1)
      `CREATE TABLE IF NOT EXISTS backup_storages (
        id text PRIMARY KEY NOT NULL,
        storage_id text NOT NULL UNIQUE,
        name text NOT NULL,
        provider_name text NOT NULL,
        credentials_encrypted text NOT NULL,
        provider_config text NOT NULL,
        verified integer DEFAULT 0 NOT NULL,
        verified_at integer,
        verification_error text,
        is_default integer DEFAULT 0 NOT NULL,
        created_at integer DEFAULT (unixepoch()) NOT NULL,
        updated_at integer DEFAULT (unixepoch()) NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS backups (
        id text PRIMARY KEY NOT NULL,
        module_id text REFERENCES modules(id) ON DELETE SET NULL,
        storage_id text NOT NULL REFERENCES backup_storages(id),
        storage_path text NOT NULL,
        backup_type text NOT NULL,
        module_version text,
        schema_version text,
        size_bytes integer,
        metadata text DEFAULT '{}' NOT NULL,
        status text DEFAULT 'in_progress' NOT NULL,
        error_message text,
        started_at integer DEFAULT (unixepoch()) NOT NULL,
        completed_at integer
      )`,
      // Backup naming support
      'ALTER TABLE backups ADD name text',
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
 * Celilo database client type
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
