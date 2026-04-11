/**
 * Backup restore service.
 * Downloads, decrypts, extracts backup archives and executes on_restore hooks.
 * For system state backups, restores the Conductor database.
 */

import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { getDbPath } from '../config/paths';
import { closeDb, getDb } from '../db/client';
import { moduleConfigs, modules, secrets as secretsTable } from '../db/schema';
import type { Backup } from '../db/schema';
import { invokeHook } from '../hooks/executor';
import { createConsoleLogger } from '../hooks/logger';
import type { ModuleManifest } from '../manifest/schema';
import { decryptSecret } from '../secrets/encryption';
import { getOrCreateMasterKey } from '../secrets/master-key';
import { shellEscape } from '../utils/shell';
import { createStorageProvider } from './backup-storage';

export interface RestoreResult {
  success: boolean;
  error?: string;
  healthCheckPassed?: boolean;
}

/**
 * Restore a system state backup (replaces the Conductor database)
 */
export async function restoreSystemStateBackup(backup: Backup): Promise<RestoreResult> {
  const provider = await createStorageProvider(backup.storageId);
  const tempDir = join(tmpdir(), `conductor-restore-${backup.id}`);

  try {
    mkdirSync(tempDir, { recursive: true });

    // Download encrypted archive
    const encryptedPath = join(tempDir, 'system.enc');
    await provider.download(backup.storagePath, encryptedPath);

    // Decrypt
    const encryptedData = JSON.parse(readFileSync(encryptedPath, 'utf-8'));
    const masterKey = await getOrCreateMasterKey();
    const base64Data = decryptSecret(encryptedData, masterKey);
    const dbData = Buffer.from(base64Data, 'base64');

    // Write restored database to temp file first
    const restoredDbPath = join(tempDir, 'conductor.db');
    writeFileSync(restoredDbPath, dbData);

    // Close current database connection
    closeDb();

    // Replace the database file
    const dbPath = getDbPath();
    copyFileSync(restoredDbPath, dbPath);

    // Remove WAL/SHM files (they're from the old DB state)
    try {
      rmSync(`${dbPath}-wal`, { force: true });
    } catch {
      // May not exist
    }
    try {
      rmSync(`${dbPath}-shm`, { force: true });
    } catch {
      // May not exist
    }

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: `System restore failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Best effort cleanup
    }
  }
}

/**
 * Build config and secret maps for a module
 */
async function buildModuleContext(moduleId: string): Promise<{
  configMap: Record<string, unknown>;
  secretMap: Record<string, string>;
}> {
  const db = getDb();

  const configs = db.select().from(moduleConfigs).where(eq(moduleConfigs.moduleId, moduleId)).all();
  const configMap: Record<string, unknown> = {};
  for (const c of configs) {
    configMap[c.key] = c.valueJson ? JSON.parse(c.valueJson) : c.value;
  }

  const secretRecords = db
    .select()
    .from(secretsTable)
    .where(eq(secretsTable.moduleId, moduleId))
    .all();
  const masterKey = await getOrCreateMasterKey();
  const secretMap: Record<string, string> = {};
  for (const s of secretRecords) {
    secretMap[s.name] = decryptSecret(
      { encryptedValue: s.encryptedValue, iv: s.iv, authTag: s.authTag },
      masterKey,
    );
  }

  return { configMap, secretMap };
}

/**
 * Restore a module data backup.
 * Downloads, decrypts, extracts, then executes the module's on_restore hook.
 * Optionally runs a health check after restore.
 */
export async function restoreModuleBackup(
  backup: Backup,
  options: { runHealthCheck?: boolean } = {},
): Promise<RestoreResult> {
  if (!backup.moduleId) {
    return { success: false, error: 'Backup has no associated module' };
  }

  const db = getDb();
  const mod = db.select().from(modules).where(eq(modules.id, backup.moduleId)).get();
  if (!mod) {
    return { success: false, error: `Module not found: ${backup.moduleId}` };
  }

  const manifest = mod.manifestData as unknown as ModuleManifest;
  const hookDef = manifest.hooks?.on_restore;
  if (!hookDef) {
    return {
      success: false,
      error: `Module '${mod.id}' has no on_restore hook defined`,
    };
  }

  const provider = await createStorageProvider(backup.storageId);
  const tempDir = join(tmpdir(), `conductor-restore-${backup.id}`);
  const restoreDir = join(tempDir, 'artifacts');

  try {
    mkdirSync(restoreDir, { recursive: true });

    // Download encrypted archive
    const encryptedPath = join(tempDir, 'backup.tar.enc');
    await provider.download(backup.storagePath, encryptedPath);

    // Decrypt
    const encryptedData = JSON.parse(readFileSync(encryptedPath, 'utf-8'));
    const masterKey = await getOrCreateMasterKey();
    const base64Data = decryptSecret(encryptedData, masterKey);
    const tarData = Buffer.from(base64Data, 'base64');

    // Write tar and extract
    const tarPath = join(tempDir, 'backup.tar');
    writeFileSync(tarPath, tarData);
    execSync(`tar -xf ${shellEscape(tarPath)} -C ${shellEscape(restoreDir)}`);

    // Build context for hook execution
    const { configMap, secretMap } = await buildModuleContext(mod.id);
    const logger = createConsoleLogger(mod.id, 'on_restore');

    // Execute on_restore hook
    const hookResult = await invokeHook(
      mod.sourcePath,
      'on_restore',
      manifest.conductor_contract,
      hookDef,
      {
        restore_dir: restoreDir,
        schema_version: backup.schemaVersion ?? '',
      },
      configMap,
      secretMap,
      logger,
      {
        debug: false,
        requiredCapabilities: manifest.requires.capabilities.map((c) => c.name),
      },
    );

    if (!hookResult.success) {
      return {
        success: false,
        error: hookResult.error ?? 'on_restore hook failed',
      };
    }

    // Run health check if requested and the module has one
    let healthCheckPassed: boolean | undefined;
    if (options.runHealthCheck && manifest.hooks?.health_check) {
      try {
        const { runModuleHealthCheck } = await import('./health-runner');
        const healthResult = await runModuleHealthCheck(mod.id, db, {
          noInteractive: true,
        });
        healthCheckPassed = healthResult.status === 'healthy';
      } catch {
        healthCheckPassed = false;
      }
    }

    return {
      success: true,
      healthCheckPassed,
    };
  } catch (error) {
    return {
      success: false,
      error: `Restore failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Best effort cleanup
    }
  }
}
