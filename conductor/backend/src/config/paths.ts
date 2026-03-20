import { homedir, platform } from 'node:os';
import { join } from 'node:path';

/**
 * Get the plugin storage path based on environment and platform
 *
 * Priority:
 * 1. CONDUCTOR_DATA_DIR environment variable (explicit override)
 * 2. ENVIRONMENT=dev uses ./conductor-data/plugins/ (for testing)
 * 3. Platform defaults:
 *    - macOS: ~/Library/Application Support/conductor/plugins/
 *    - Linux: /var/lib/conductor/plugins/
 *
 * @returns Absolute path to plugin storage directory
 */
export function getPluginStoragePath(): string {
  // Explicit override
  if (process.env.CONDUCTOR_DATA_DIR) {
    return join(process.env.CONDUCTOR_DATA_DIR, 'plugins');
  }

  // Development mode
  if (process.env.ENVIRONMENT === 'dev') {
    return join(process.cwd(), 'conductor-data', 'plugins');
  }

  // Platform defaults
  if (platform() === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'conductor', 'plugins');
  }

  // Linux/other
  return '/var/lib/conductor/plugins';
}

/**
 * Get the base data directory for Conductor
 *
 * @returns Absolute path to base data directory
 */
export function getDataDir(): string {
  // Explicit override
  if (process.env.CONDUCTOR_DATA_DIR) {
    return process.env.CONDUCTOR_DATA_DIR;
  }

  // Development mode
  if (process.env.ENVIRONMENT === 'dev') {
    return join(process.cwd(), 'conductor-data');
  }

  // Platform defaults
  if (platform() === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'conductor');
  }

  // Linux/other
  return '/var/lib/conductor';
}

/**
 * Get the master key file path
 *
 * @returns Absolute path to master key file
 */
export function getMasterKeyPath(): string {
  // Explicit override
  if (process.env.CONDUCTOR_MASTER_KEY_PATH) {
    return process.env.CONDUCTOR_MASTER_KEY_PATH;
  }

  // Use base data directory + master.key
  return join(getDataDir(), 'master.key');
}

/**
 * Get database file path
 *
 * Priority:
 * 1. CONDUCTOR_DB_PATH environment variable (explicit override)
 * 2. <data-dir>/conductor.db (platform-specific)
 *
 * @returns Absolute path to database file
 */
export function getDbPath(): string {
  // Explicit override
  if (process.env.CONDUCTOR_DB_PATH) {
    return process.env.CONDUCTOR_DB_PATH;
  }

  // Use data directory + conductor.db
  return join(getDataDir(), 'conductor.db');
}

/**
 * Shorten a path by replacing the conductor data directory with $CONDUCTOR_DATA
 * For display purposes in CLI output.
 *
 * @param absolutePath - Absolute path to shorten
 * @returns Shortened path with $CONDUCTOR_DATA prefix
 */
export function shortenPath(absolutePath: string): string {
  const dataDir = getDataDir();
  if (absolutePath.startsWith(dataDir)) {
    return absolutePath.replace(dataDir, '$CONDUCTOR_DATA');
  }
  return absolutePath;
}
