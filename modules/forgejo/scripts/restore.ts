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
 * Runs ON the management host and reaches the forge LXC via the remote-ops
 * primitives. Binary artifacts stream from the restore dir through the streaming
 * primitives' local-shell pipe (binary-safe — never captured in JS).
 *
 * Contract: returns `{ restored_items }`.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  defineHook,
  execRunner,
  probe,
  pushFile,
  runAppCommand,
  serviceCtl,
  streamRestore,
  waitFor,
} from '@celilo/capabilities';
import type { ForgejoConfig } from '../celilo/types';

const DB_PATH = '/var/lib/forgejo/data/forgejo.db';
const WORK_PATH = '/var/lib/forgejo';

export default defineHook<ForgejoConfig, [], [], 'on_restore'>({
  hook: 'on_restore',
  requires: [],
  handler: async (ctx) => {
    const { systems, logger } = ctx;
    const run = execRunner;
    const restoreDir = ctx.restore_dir as string;
    const schemaVersion = (ctx.schema_version as string) || '';

    const self = systems[0];
    if (!self) {
      throw new Error('No deployed system found');
    }
    if (!restoreDir) {
      throw new Error('No restore_dir provided');
    }

    const restored: string[] = [];

    if (schemaVersion) {
      logger.info(`Restoring from backup (schema version: ${schemaVersion})`);
    }

    // Stop the daemon so the DB + repos can be replaced atomically.
    logger.info('Stopping forgejo.service...');
    const stop = serviceCtl(self, 'forgejo.service', 'stop', run, { timeoutMs: 30000 });
    if (!stop.ok) {
      logger.warn(`Failed to stop forgejo cleanly: ${stop.stderr}`);
    }

    // 1. data/ (LFS, attachments, avatars, packages). Restored BEFORE the DB so
    //    the consistent DB snapshot below is the final word.
    const dataFile = join(restoreDir, 'data.tar');
    if (existsSync(dataFile)) {
      logger.info('Restoring data directory...');
      const r = streamRestore(self, dataFile, `tar -xf - -C ${WORK_PATH}`, run, {
        timeoutMs: 180000,
      });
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
      const r = streamRestore(self, repoFile, `tar -xf - -C ${WORK_PATH}`, run, {
        timeoutMs: 180000,
      });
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
      // escape-hatch: clear stale WAL/SHM sidecars before swapping the DB file.
      runAppCommand(self, `rm -f ${DB_PATH}-wal ${DB_PATH}-shm`, run, { timeoutMs: 15000 });
      const r = pushFile(self, dbFile, DB_PATH, run, { timeoutMs: 120000 });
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
      const r = pushFile(self, iniFile, '/etc/forgejo/app.ini', run, { timeoutMs: 30000 });
      if (r.ok) {
        restored.push('app.ini');
      } else {
        logger.warn(`app.ini restore failed: ${r.stderr}`);
      }
    }

    // Fix ownership: the daemon runs as `forgejo`; app.ini is root:forgejo 0660.
    logger.info('Fixing ownership...');
    // escape-hatch: post-restore ownership/permission fixups on freshly-written
    // files; not desired-state (one-shot after a data restore), no capability.
    runAppCommand(self, `chown -R forgejo:forgejo ${WORK_PATH}`, run, { timeoutMs: 60000 });
    runAppCommand(
      self,
      'chown root:forgejo /etc/forgejo/app.ini && chmod 0660 /etc/forgejo/app.ini',
      run,
      { timeoutMs: 15000 },
    );

    // Start the daemon (runs any forward migrations on the restored DB).
    logger.info('Starting forgejo.service...');
    const start = serviceCtl(self, 'forgejo.service', 'start', run, { timeoutMs: 60000 });
    if (!start.ok) {
      throw new Error(`Failed to start forgejo: ${start.stderr}`);
    }

    // Wait for the API to come back up (30 × 5s = ~150s).
    logger.info('Waiting for Forgejo API...');
    const apiReady = await waitFor(
      () =>
        probe(self, { kind: 'http', url: 'http://localhost:3000/api/v1/version' }, run, {
          timeoutMs: 10000,
        }).healthy,
      {
        attempts: 30,
        intervalMs: 5000,
        onAttempt: (n) => {
          if (n % 6 === 0) {
            logger.info(`Still waiting for API... (${n * 5}s)`);
          }
        },
      },
    );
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
