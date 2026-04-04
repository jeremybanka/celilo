/**
 * Backup metadata service - CRUD operations for backup records.
 * Tracks both system state and module data backups.
 */

import { randomUUID } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { type Backup, type BackupStatus, type BackupType, backups } from '../db/schema';

export interface CreateBackupParams {
  moduleId?: string | null;
  storageId: string;
  storagePath: string;
  backupType: BackupType;
  moduleVersion?: string;
}

export interface BackupRecord extends Backup {
  id: string;
}

/**
 * Create a new backup record (status: in_progress)
 */
export function createBackupRecord(params: CreateBackupParams): BackupRecord {
  const db = getDb();
  const id = randomUUID();
  const now = new Date();

  const values = {
    id,
    moduleId: params.moduleId ?? null,
    storageId: params.storageId,
    storagePath: params.storagePath,
    backupType: params.backupType,
    moduleVersion: params.moduleVersion ?? null,
    schemaVersion: null,
    sizeBytes: null,
    metadata: {},
    status: 'in_progress' as BackupStatus,
    errorMessage: null,
    startedAt: now,
    completedAt: null,
  };

  db.insert(backups).values(values).run();

  return { ...values, startedAt: now, completedAt: null } as BackupRecord;
}

/**
 * Mark a backup as completed with final metadata
 */
export function completeBackup(
  id: string,
  params: {
    sizeBytes: number;
    metadata?: Record<string, unknown>;
    schemaVersion?: string;
  },
): void {
  const db = getDb();
  db.update(backups)
    .set({
      status: 'completed' as BackupStatus,
      sizeBytes: params.sizeBytes,
      metadata: params.metadata ?? {},
      schemaVersion: params.schemaVersion ?? null,
      completedAt: new Date(),
    })
    .where(eq(backups.id, id))
    .run();
}

/**
 * Mark a backup as failed
 */
export function failBackup(id: string, errorMessage: string): void {
  const db = getDb();
  db.update(backups)
    .set({
      status: 'failed' as BackupStatus,
      errorMessage,
      completedAt: new Date(),
    })
    .where(eq(backups.id, id))
    .run();
}

/**
 * Get a backup by ID
 */
export function getBackup(id: string): Backup | null {
  const db = getDb();
  const result = db.select().from(backups).where(eq(backups.id, id)).limit(1).all();
  if (result.length === 0) return null;
  return result[0];
}

/**
 * List backups with optional module filter and limit
 */
export function listBackups(options?: {
  moduleId?: string;
  limit?: number;
}): Backup[] {
  const db = getDb();
  const limit = options?.limit ?? 20;

  if (options?.moduleId) {
    return db
      .select()
      .from(backups)
      .where(eq(backups.moduleId, options.moduleId))
      .orderBy(desc(backups.startedAt))
      .limit(limit)
      .all();
  }

  return db.select().from(backups).orderBy(desc(backups.startedAt)).limit(limit).all();
}

/**
 * List completed backups for a specific module, ordered newest first
 */
export function listCompletedBackupsForModule(moduleId: string): Backup[] {
  const db = getDb();
  return db
    .select()
    .from(backups)
    .where(eq(backups.moduleId, moduleId))
    .orderBy(desc(backups.startedAt))
    .all()
    .filter((b) => b.status === 'completed');
}

/**
 * Delete a backup record
 */
export function deleteBackupRecord(id: string): void {
  const db = getDb();
  db.delete(backups).where(eq(backups.id, id)).run();
}

/**
 * Format bytes into human-readable size
 */
export function formatSize(bytes: number | null): string {
  if (bytes === null || bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = bytes;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex++;
  }
  return `${size.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}
