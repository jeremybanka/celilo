import { homedir, platform } from 'node:os';
import { join } from 'node:path';

/**
 * Get the module storage path based on environment and platform
 *
 * Priority:
 * 1. CELILO_DATA_DIR environment variable (explicit override)
 * 2. ENVIRONMENT=dev uses ./celilo-data/modules/ (for testing)
 * 3. Platform defaults:
 *    - macOS: ~/Library/Application Support/celilo/modules/
 *    - Linux: /var/lib/celilo/modules/
 *
 * @returns Absolute path to module storage directory
 */
export function getModuleStoragePath(): string {
  // Explicit override
  if (process.env.CELILO_DATA_DIR) {
    return join(process.env.CELILO_DATA_DIR, 'modules');
  }

  // Development mode
  if (process.env.ENVIRONMENT === 'dev') {
    return join(process.cwd(), 'celilo-data', 'modules');
  }

  // Platform defaults
  if (platform() === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'celilo', 'modules');
  }

  // Linux/other
  return '/var/lib/celilo/modules';
}

/**
 * Get the base data directory for Celilo
 *
 * @returns Absolute path to base data directory
 */
export function getDataDir(): string {
  // Explicit override
  if (process.env.CELILO_DATA_DIR) {
    return process.env.CELILO_DATA_DIR;
  }

  // Development mode
  if (process.env.ENVIRONMENT === 'dev') {
    return join(process.cwd(), 'celilo-data');
  }

  // Platform defaults
  if (platform() === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'celilo');
  }

  // Linux/other
  return '/var/lib/celilo';
}

/**
 * Get the master key file path
 *
 * @returns Absolute path to master key file
 */
export function getMasterKeyPath(): string {
  // Explicit override
  if (process.env.CELILO_MASTER_KEY_PATH) {
    return process.env.CELILO_MASTER_KEY_PATH;
  }

  // Use base data directory + master.key
  return join(getDataDir(), 'master.key');
}

/**
 * Get database file path
 *
 * Priority:
 * 1. CELILO_DB_PATH environment variable (explicit override)
 * 2. <data-dir>/celilo.db (platform-specific)
 *
 * @returns Absolute path to database file
 */
export function getDbPath(): string {
  // Explicit override
  if (process.env.CELILO_DB_PATH) {
    return process.env.CELILO_DB_PATH;
  }

  // Use data directory + celilo.db
  return join(getDataDir(), 'celilo.db');
}

/**
 * Get the SQLite event-bus database file path.
 *
 * Priority:
 * 1. EVENT_BUS_DB environment variable (the bus library's native name —
 *    used by the event-bus CLI, defineHandler, and any standalone tool)
 * 2. <data-dir>/events.db (platform-specific)
 *
 * Kept separate from the main celilo.db so the bus library remains
 * standalone — the bus owns its own schema and migrations.
 *
 * @returns Absolute path to event-bus database
 */
export function getEventBusPath(): string {
  if (process.env.EVENT_BUS_DB) {
    return process.env.EVENT_BUS_DB;
  }
  return join(getDataDir(), 'events.db');
}

/**
 * Shorten a path by replacing the celilo data directory with $CELILO_DATA
 * For display purposes in CLI output.
 *
 * @param absolutePath - Absolute path to shorten
 * @returns Shortened path with $CELILO_DATA prefix
 */
export function shortenPath(absolutePath: string): string {
  const dataDir = getDataDir();
  if (absolutePath.startsWith(dataDir)) {
    return absolutePath.replace(dataDir, '$CELILO_DATA');
  }
  return absolutePath;
}
