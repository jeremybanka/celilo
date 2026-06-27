/**
 * forgejo — on_restore hook (ISS-0166).
 *
 * Reconstitutes a forge from the artifacts captured by backup.ts. Receives
 * restore_dir (extracted artifacts) + schema_version metadata from the original
 * backup (mirrors modules/authentik/scripts/restore.ts).
 *
 * Works onto a DIFFERENT host/IP than the source, so it can back the rehearsal
 * orchestrator (ISS-0165) as well as in-place rollback. Forgejo runs its own
 * sequential DB migrations on startup, so restoring an older DB onto a newer
 * binary auto-migrates forward — which is exactly the upgrade-rollback path.
 *
 * Runs ON the management host and reaches the forge LXC over SSH as root.
 *
 * Contract: returns `{ restored_items }`.
 */

import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defineHook } from '@celilo/capabilities';
import type { ForgejoConfig } from '../celilo/types';

const SSH = 'ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no';
const DB_PATH = '/var/lib/forgejo/data/forgejo.db';
const WORK_PATH = '/var/lib/forgejo';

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

export default defineHook<ForgejoConfig, [], [], 'on_restore'>({
  hook: 'on_restore',
  requires: [],
  handler: async (ctx) => {
    const { systems, logger } = ctx;
    const restoreDir = ctx.restore_dir as string;
    const schemaVersion = (ctx.schema_version as string) || '';

    const containerIp = systems[0]?.ipv4_address ?? '';
    if (!containerIp) {
      throw new Error('No deployed system found');
    }
    if (!restoreDir) {
      throw new Error('No restore_dir provided');
    }

    const ssh = `${SSH} root@${containerIp}`;
    const restored: string[] = [];

    if (schemaVersion) {
      logger.info(`Restoring from backup (schema version: ${schemaVersion})`);
    }

    // Stop the daemon so the DB + repos can be replaced atomically.
    logger.info('Stopping forgejo.service...');
    const stop = run(`${ssh} "systemctl stop forgejo.service"`, 30000);
    if (!stop.ok) {
      logger.warn(`Failed to stop forgejo cleanly: ${stop.stderr}`);
    }

    // 1. data/ (LFS, attachments, avatars, packages). Restored BEFORE the DB so
    //    the consistent DB snapshot below is the final word.
    const dataFile = join(restoreDir, 'data.tar');
    if (existsSync(dataFile)) {
      logger.info('Restoring data directory...');
      const r = run(`cat "${dataFile}" | ${ssh} "tar -xf - -C ${WORK_PATH}"`, 180000);
      if (r.ok) {
        restored.push('data');
        logger.success('Data directory restored');
      } else {
        logger.warn(`Data restore failed: ${r.stderr}`);
      }
    }

    // 2. repositories/ (the git repos).
    const repoFile = join(restoreDir, 'repositories.tar');
    if (existsSync(repoFile)) {
      logger.info('Restoring repositories...');
      const r = run(`cat "${repoFile}" | ${ssh} "tar -xf - -C ${WORK_PATH}"`, 180000);
      if (r.ok) {
        restored.push('repositories');
        logger.success('Repositories restored');
      } else {
        logger.warn(`Repositories restore failed: ${r.stderr}`);
      }
    }

    // 3. The consistent SQLite snapshot — overwrites any DB unpacked above, and
    //    drop stale WAL/SHM sidecars so forgejo opens the restored file cleanly.
    const dbFile = join(restoreDir, 'forgejo.db');
    if (existsSync(dbFile)) {
      logger.info('Restoring SQLite database...');
      run(`${ssh} "rm -f ${DB_PATH}-wal ${DB_PATH}-shm"`, 15000);
      const r = run(`cat "${dbFile}" | ${ssh} "cat > ${DB_PATH}"`, 120000);
      if (!r.ok) {
        throw new Error(`Database restore failed: ${r.stderr}`);
      }
      restored.push('database');
      logger.success('Database restored');
    } else {
      throw new Error('No forgejo.db in backup — cannot restore');
    }

    // 4. app.ini — needed to decrypt the DB's SECRET_KEY-encrypted columns.
    const iniFile = join(restoreDir, 'app.ini');
    if (existsSync(iniFile)) {
      logger.info('Restoring app.ini...');
      const r = run(`cat "${iniFile}" | ${ssh} "cat > /etc/forgejo/app.ini"`, 30000);
      if (r.ok) {
        restored.push('app.ini');
      } else {
        logger.warn(`app.ini restore failed: ${r.stderr}`);
      }
    }

    // Fix ownership: the daemon runs as `forgejo`; app.ini is root:forgejo 0660.
    logger.info('Fixing ownership...');
    run(`${ssh} "chown -R forgejo:forgejo ${WORK_PATH}"`, 60000);
    run(`${ssh} "chown root:forgejo /etc/forgejo/app.ini && chmod 0660 /etc/forgejo/app.ini"`, 15000);

    // Start the daemon (runs any forward migrations on the restored DB).
    logger.info('Starting forgejo.service...');
    const start = run(`${ssh} "systemctl start forgejo.service"`, 60000);
    if (!start.ok) {
      throw new Error(`Failed to start forgejo: ${start.stderr}`);
    }

    // Wait for the API to come back up.
    logger.info('Waiting for Forgejo API...');
    let apiReady = false;
    for (let i = 0; i < 30; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      const check = run(
        `${ssh} "curl -sf --connect-timeout 3 --max-time 5 http://localhost:3000/api/v1/version"`,
        10000,
      );
      if (check.ok) {
        apiReady = true;
        break;
      }
      if (i % 6 === 5) {
        logger.info(`Still waiting for API... (${(i + 1) * 5}s)`);
      }
    }
    if (!apiReady) {
      logger.warn('API did not become ready within 150s — forgejo may still be starting');
    } else {
      logger.success('Forgejo API is responding');
    }

    logger.success(`Restore complete: ${restored.join(', ')}`);

    return {
      restored_items: restored.length,
    };
  },
});
