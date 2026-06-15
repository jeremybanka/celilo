import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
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
      // Module systems (v2/MODULE_SYSTEMS_ADDRESSING.md) — a module's 0..N
      // deployed hosts. Fresh DBs get this via migration 0007; existing installs
      // get it here. Replaces the scalar target_ip/vmid rows in module_configs.
      `CREATE TABLE IF NOT EXISTS module_systems (
        module_id text NOT NULL REFERENCES modules(id) ON DELETE cascade,
        name text NOT NULL,
        hostname text NOT NULL,
        ipv4_address text NOT NULL,
        zone text NOT NULL,
        infra_type text NOT NULL,
        machine_id text REFERENCES machines(id),
        service_id text REFERENCES container_services(id),
        vmid integer,
        created_at integer DEFAULT (unixepoch()) NOT NULL,
        updated_at integer DEFAULT (unixepoch()) NOT NULL,
        PRIMARY KEY (module_id, name)
      )`,
      // Aspect consent decision (ISS-0027). Fresh DBs get this via migration
      // 0008; existing installs get it here. Defaults to true so pre-existing
      // rows (all approvals) keep running; false = a durable refusal.
      'ALTER TABLE aspect_approvals ADD consented integer DEFAULT true NOT NULL',
      // Internal-DNS A-record ledger (CELILO_DOCTOR_FLEET_DRIFT.md Phase 4).
      // Fresh DBs get this via migration 0010; existing installs get it here
      // because migrate() only runs on fresh DBs (ISS-0100). The doctor's
      // schema-drift check is the safety net for when this list and the
      // migrations diverge.
      'CREATE TABLE IF NOT EXISTS dns_internal_records (id integer PRIMARY KEY AUTOINCREMENT NOT NULL, provider_module_id text NOT NULL, consumer_module_id text NOT NULL, host text NOT NULL, ip text NOT NULL, registered_at integer DEFAULT (unixepoch()) NOT NULL, FOREIGN KEY (provider_module_id) REFERENCES modules(id) ON UPDATE no action ON DELETE cascade, FOREIGN KEY (consumer_module_id) REFERENCES modules(id) ON UPDATE no action ON DELETE cascade)',
      'CREATE UNIQUE INDEX IF NOT EXISTS dns_internal_records_provider_host_idx ON dns_internal_records (provider_module_id, host)',
    ];

    for (const stmt of alterStatements) {
      try {
        sqlite.exec(stmt);
      } catch {
        // Column already exists — fine
      }
    }

    // web_routes hostname migration (CADDY_HOSTNAME_LIST design).
    // Drizzle's auto-migrate path (`migrate()`) only runs for fresh
    // databases — for existing celilo installs we apply the schema
    // change here. Phase 0 + no production users = destructive
    // rebuild; modules repopulate routes on their next deploy.
    try {
      const cols = sqlite.query("SELECT name FROM pragma_table_info('web_routes')").all() as Array<{
        name: string;
      }>;
      const hasHostname = cols.some((c) => c.name === 'hostname');
      const hasOldColumns = cols.some((c) => c.name === 'subdomain' || c.name === 'custom_domain');
      if (!hasHostname && cols.length > 0) {
        // Old shape detected (or missing hostname) — drop and recreate.
        // Wrap in a transaction so the table is never half-migrated.
        sqlite.exec('BEGIN');
        try {
          sqlite.exec('DROP TABLE web_routes');
          sqlite.exec(`CREATE TABLE web_routes (
            id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
            slug text NOT NULL,
            module_id text NOT NULL,
            type text NOT NULL,
            path text NOT NULL,
            hostname text NOT NULL,
            target_host text,
            target_port integer,
            websocket integer DEFAULT false NOT NULL,
            content_hash text,
            created_at integer DEFAULT (unixepoch()) NOT NULL,
            updated_at integer DEFAULT (unixepoch()) NOT NULL,
            FOREIGN KEY (module_id) REFERENCES modules(id) ON UPDATE no action ON DELETE cascade
          )`);
          sqlite.exec(
            'CREATE UNIQUE INDEX web_routes_hostname_path_idx ON web_routes (hostname, path)',
          );
          sqlite.exec('COMMIT');
          if (hasOldColumns) {
            console.log(
              'web_routes migrated to hostname-based schema. Modules will repopulate their routes on next deploy.',
            );
          }
        } catch (err) {
          sqlite.exec('ROLLBACK');
          throw err;
        }
      }
    } catch (err) {
      console.error('Failed to migrate web_routes schema:', err);
      throw err;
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

  // One-time upgrade backfill for the target_ip → module_systems refactor
  // (v2/MODULE_SYSTEMS_ADDRESSING.md). Runs for both paths above: needsMigration
  // has already ensured the module_systems table exists (via migration 0007 for
  // a fresh DB, or the imperative CREATE for an existing install). A deployment
  // created before the refactor has its host data only in module_configs /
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
