import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import { type DbClient, closeDb, createDbClient, findMigrationsFolder } from './client';

/**
 * Apply pending drizzle migrations to an open DB. Idempotent — drizzle applies
 * only migrations newer than the latest recorded in `__drizzle_migrations`.
 * The single migration mechanism (ISS-0100); createDbClient also calls this
 * shape on open (auto-migrate).
 */
export function runMigrationsOn(db: DbClient): void {
  migrate(db, { migrationsFolder: findMigrationsFolder() });
}

/**
 * Run database migrations (standalone entrypoint — `bun run src/db/migrate.ts`).
 * createDbClient already migrates on open; this re-asserts for explicit use.
 */
export async function runMigrations(dbPath?: string) {
  console.log('Running database migrations...');
  const db = createDbClient(dbPath ? { path: dbPath } : undefined);
  try {
    runMigrationsOn(db);
    console.log('Migrations completed successfully');
  } catch (error) {
    console.error('Migration failed:', error);
    throw error;
  } finally {
    closeDb();
  }
}

// Run migrations if executed directly
if (import.meta.main) {
  runMigrations().catch((error) => {
    console.error('Failed to run migrations:', error);
    process.exit(1);
  });
}
