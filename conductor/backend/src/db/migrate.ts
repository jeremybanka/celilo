import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import { closeDb, createDbClient } from './client';

/**
 * Run database migrations
 */
export async function runMigrations(dbPath?: string) {
  console.log('Running database migrations...');

  const db = createDbClient(dbPath ? { path: dbPath } : undefined);

  try {
    await migrate(db, { migrationsFolder: './drizzle' });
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
