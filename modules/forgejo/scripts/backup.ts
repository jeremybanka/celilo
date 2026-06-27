/**
 * forgejo — on_backup hook (ISS-0166).
 *
 * Captures the forge's entire stateful surface into the celilo-provided
 * backup_dir. Celilo handles archiving, encryption, and upload (same contract
 * as modules/authentik/scripts/backup.ts).
 *
 * Forgejo is a single static binary over SQLite, so the state is simpler than
 * authentik's (no Docker/Postgres):
 *   - forgejo.db        consistent online snapshot via `sqlite3 .backup`
 *                       (WAL-safe; no service downtime — ISS-0148)
 *   - data.tar          /var/lib/forgejo/data minus the live DB files
 *                       (LFS, attachments, avatars, packages, indexes)
 *   - repositories.tar  /var/lib/forgejo/repositories (the git repos)
 *   - app.ini           /etc/forgejo/app.ini — carries the runtime-mutated
 *                       SECRET_KEY + the OAuth auth source; without it a
 *                       restored DB can't decrypt its secrets.
 *
 * Runs ON the management host and reaches the forge LXC over SSH as root,
 * mirroring health-check.ts. `sqlite3` is installed by the forgejo role.
 *
 * Contract: returns `{ artifact_count, size_bytes, schema_version }`.
 */

import { execSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { defineHook } from '@celilo/capabilities';
import type { ForgejoConfig } from '../celilo/types';

const SSH = 'ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no';
const DB_PATH = '/var/lib/forgejo/data/forgejo.db';
const WORK_PATH = '/var/lib/forgejo';
const TMP_DB = '/tmp/celilo-forgejo-backup.db';

function run(cmd: string, timeoutMs = 60000): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execSync(cmd, {
      encoding: 'utf-8',
      timeout: timeoutMs,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    return { ok: true, stdout, stderr: '' };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (err.stdout || '').toString().trim(),
      stderr: (err.stderr || err.message || '').toString().trim(),
    };
  }
}

/** Add a written file to the running tally if it exists and is non-empty. */
function tally(path: string): number {
  if (existsSync(path) && statSync(path).size > 0) {
    return statSync(path).size;
  }
  return 0;
}

export default defineHook<ForgejoConfig, [], [], 'on_backup'>({
  hook: 'on_backup',
  requires: [],
  handler: async (ctx) => {
    const { systems, logger } = ctx;
    const backupDir = ctx.backup_dir as string;

    const containerIp = systems[0]?.ipv4_address ?? '';
    if (!containerIp) {
      throw new Error('No deployed system found');
    }
    if (!backupDir) {
      throw new Error('No backup_dir provided');
    }

    const ssh = `${SSH} root@${containerIp}`;
    let artifactCount = 0;
    let totalSize = 0;

    // Schema version (metadata that flows to on_restore).
    const versionResult = run(`${ssh} "sqlite3 ${DB_PATH} 'SELECT version FROM version;'"`, 15000);
    const schemaVersion = versionResult.ok ? versionResult.stdout.trim() : '';

    // 1. Consistent online SQLite snapshot. `.backup` is WAL-safe and takes no
    //    write lock for long, so the forge stays up.
    logger.info('Snapshotting SQLite database (sqlite3 .backup)...');
    const snap = run(`${ssh} "sqlite3 ${DB_PATH} \\".backup ${TMP_DB}\\""`, 120000);
    if (!snap.ok) {
      throw new Error(`SQLite .backup failed: ${snap.stderr}`);
    }
    // Fetch the snapshot bytes via a shell redirect (binary-safe — not captured
    // in JS, so no trailing-whitespace stripping), then remove the temp copy.
    const dbFile = join(backupDir, 'forgejo.db');
    const fetchDb = run(`${ssh} "cat ${TMP_DB}" > "${dbFile}"`, 120000);
    run(`${ssh} "rm -f ${TMP_DB}"`, 15000);
    if (!fetchDb.ok || tally(dbFile) === 0) {
      throw new Error(`Failed to fetch DB snapshot: ${fetchDb.stderr || 'empty file'}`);
    }
    totalSize += tally(dbFile);
    artifactCount++;
    logger.info(`Database snapshot: ${(tally(dbFile) / 1024 / 1024).toFixed(1)} MB`);

    // 2. data/ minus the live DB files (we captured a consistent copy above).
    logger.info('Archiving data directory...');
    const dataFile = join(backupDir, 'data.tar');
    const dataResult = run(
      `${ssh} "tar -cf - -C ${WORK_PATH} --exclude='data/forgejo.db*' data" > "${dataFile}"`,
      180000,
    );
    if (dataResult.ok && tally(dataFile) > 0) {
      totalSize += tally(dataFile);
      artifactCount++;
      logger.info(`Data archive: ${(tally(dataFile) / 1024 / 1024).toFixed(1)} MB`);
    } else {
      logger.warn(`Data archive empty or failed: ${dataResult.stderr}`);
    }

    // 3. repositories/ (the git repos).
    logger.info('Archiving repositories...');
    const repoFile = join(backupDir, 'repositories.tar');
    const repoResult = run(
      `${ssh} "tar -cf - -C ${WORK_PATH} repositories" > "${repoFile}"`,
      180000,
    );
    if (repoResult.ok && tally(repoFile) > 0) {
      totalSize += tally(repoFile);
      artifactCount++;
      logger.info(`Repositories archive: ${(tally(repoFile) / 1024 / 1024).toFixed(1)} MB`);
    } else {
      logger.warn(`Repositories archive empty or failed: ${repoResult.stderr}`);
    }

    // 4. app.ini — required to decrypt the DB's SECRET_KEY-encrypted columns.
    logger.info('Backing up app.ini...');
    const iniFile = join(backupDir, 'app.ini');
    const iniResult = run(`${ssh} "cat /etc/forgejo/app.ini" > "${iniFile}"`, 30000);
    if (iniResult.ok && tally(iniFile) > 0) {
      totalSize += tally(iniFile);
      artifactCount++;
    } else {
      throw new Error(`Failed to back up app.ini: ${iniResult.stderr}`);
    }

    logger.success(
      `Backup complete: ${artifactCount} artifacts, ${(totalSize / 1024 / 1024).toFixed(1)} MB total`,
    );

    return {
      artifact_count: artifactCount,
      size_bytes: totalSize,
      schema_version: schemaVersion,
    };
  },
});
