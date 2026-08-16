import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUSY_TIMEOUT_MS, ensureWalMode } from '@celilo/event-bus/wal';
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
 * Create database client and run migrations if needed
 */
export function createDbClient(config?: Partial<DatabaseConfig>) {
  const dbPath = config?.path ?? getDbPath();
  const readonly = config?.readonly ?? false;

  // bun:sqlite's `create: true` makes the file but not the parent directory.
  // First-run after a fresh install hits this — without recursive mkdir we
  // get SQLITE_CANTOPEN before init can write its config.
  if (!readonly) {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const sqlite = new Database(dbPath, {
    readonly,
    create: true,
  });

  // Set FIRST so it covers every statement below, including the migrations. A
  // command that opens the db while a deploy still holds it used to die on
  // SQLITE_BUSY immediately instead of waiting (#798).
  sqlite.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);

  // Enable foreign keys
  sqlite.run('PRAGMA foreign_keys = ON');

  // Enable WAL mode for better concurrency. busy_timeout does NOT cover this
  // transition, so the switch needs its own retry — see ensureWalMode.
  if (!readonly) {
    ensureWalMode(sqlite);
  }

  const db = drizzle(sqlite, { schema });

  // Apply migrations on open (ISS-0100). Drizzle's migrator is the single
  // migration mechanism for ALL DBs — fresh and existing — and the only place
  // schema changes live (the old imperative hand-list is gone). migrate() is
  // idempotent: it applies every migration newer than the latest recorded in
  // `__drizzle_migrations` and no-ops once current.
  //
  // One-time caveat (ISS-0100): an existing DB from the hand-list era has a
  // frozen `__drizzle_migrations` watermark; it must be remediated by hand
  // (stamp the watermark to the latest migration + create any missing table)
  // BEFORE this code opens it, or migrate() re-runs already-applied migrations
  // and throws. `celilo system doctor` (checkSchemaDrift) detects the drift.
  if (!readonly) {
    try {
      const migrationsFolder = findMigrationsFolder();
      migrate(db, { migrationsFolder });
    } catch (error) {
      console.error('Failed to run migrations:', error);
      throw error;
    }
  }

  // One-time upgrade backfill for the target_ip → module_systems refactor
  // (openspec/specs/module-systems-addressing/spec.md). migrate() above has ensured the
  // module_systems table exists (migration 0007). A deployment created before
  // the refactor has its host data only in module_configs /
  // ip_allocations / module_infrastructure and an EMPTY module_systems, so its
  // modules resolve to no system and the migrated hooks throw "No deployed
  // system found". This lifts that state across. Idempotent (skips modules
  // already recorded), so a no-op on a fresh DB and on every steady-state open.
  // Logged so the upgrade is operator-visible, not silent magic.
  if (!readonly) {
    try {
      const { backfillModuleSystems } = require('../services/deployed-systems');
      const filled = backfillModuleSystems(db) as string[];
      if (filled.length > 0) {
        console.log(
          `Backfilled module_systems for ${filled.length} module(s): ${filled.join(', ')}`,
        );
      }
    } catch (error) {
      console.error('Failed to backfill module_systems:', error);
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
