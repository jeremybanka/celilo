/**
 * Authentik Restore Hook
 *
 * Restores from backup artifacts:
 * 1. Stops Authentik services (keeps PostgreSQL running)
 * 2. Restores PostgreSQL database from pg_dump
 * 3. Restores media, custom templates, and certificates
 * 4. Restarts all services
 *
 * The module's on_restore hook receives restore_dir containing the extracted
 * backup artifacts, plus schema_version metadata from the original backup.
 * Authentik manages its own Django migrations — after restoring an older
 * database, Authentik will auto-apply any needed migrations on startup. Binary
 * artifacts stream from the restore dir through the streaming primitives'
 * local-shell pipe (binary-safe — never captured in JS).
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'on_restore'
 * for the typed `{ restored_items: number }` return shape.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  defineHook,
  execRunner,
  probe,
  runAppCommand,
  streamRestore,
  waitFor,
} from '@celilo/capabilities';
import type { AuthentikConfig } from '../celilo/types';

const COMPOSE = 'docker compose -f /opt/authentik/docker-compose.yml';

export default defineHook<AuthentikConfig, [], [], 'on_restore'>({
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

    const restoredItems: string[] = [];

    if (schemaVersion) {
      logger.info(`Restoring from backup (schema version: ${schemaVersion})`);
    }

    // 1. Stop Authentik server and worker (keep PostgreSQL and Redis running for restore)
    logger.info('Stopping Authentik services...');
    // escape-hatch: authentik runs under docker compose (not systemd), so
    // start/stop is a compose CLI call rather than serviceCtl.
    const stopResult = runAppCommand(self, `${COMPOSE} stop server worker`, run, {
      timeoutMs: 30000,
    });
    if (!stopResult.ok) {
      logger.warn(`Failed to stop services cleanly: ${stopResult.stderr}`);
    }

    // 2. Restore PostgreSQL database
    const pgDumpFile = join(restoreDir, 'authentik.sql');
    if (existsSync(pgDumpFile)) {
      logger.info('Restoring PostgreSQL database...');

      // Drop and recreate the database
      // escape-hatch: DROP/CREATE DATABASE via the psql CLI in the postgres
      // container; no HTTP API and not desired-state (a destructive restore op).
      const dropResult = runAppCommand(
        self,
        `${COMPOSE} exec -T postgresql psql -U authentik -d postgres -c 'DROP DATABASE IF EXISTS authentik;' -c 'CREATE DATABASE authentik OWNER authentik;'`,
        run,
        { timeoutMs: 30000 },
      );
      if (!dropResult.ok) {
        throw new Error(`Failed to recreate database: ${dropResult.stderr}`);
      }

      // Restore from dump (binary-safe: the dump streams into psql's stdin).
      const restoreResult = streamRestore(
        self,
        pgDumpFile,
        `${COMPOSE} exec -T postgresql psql -U authentik -d authentik`,
        run,
        { timeoutMs: 120000 },
      );
      if (!restoreResult.ok) {
        throw new Error(`PostgreSQL restore failed: ${restoreResult.stderr}`);
      }
      restoredItems.push('PostgreSQL database');
      logger.success('PostgreSQL database restored');
    } else {
      logger.warn('No PostgreSQL dump found in backup — skipping database restore');
    }

    // 3. Restore media files
    const mediaFile = join(restoreDir, 'media.tar');
    if (existsSync(mediaFile)) {
      logger.info('Restoring media files...');
      const result = streamRestore(self, mediaFile, 'tar -xf - -C /opt/authentik', run, {
        timeoutMs: 30000,
      });
      if (result.ok) {
        restoredItems.push('media files');
        logger.success('Media files restored');
      } else {
        logger.warn(`Media restore failed: ${result.stderr}`);
      }
    }

    // 4. Restore custom templates
    const templatesFile = join(restoreDir, 'custom-templates.tar');
    if (existsSync(templatesFile)) {
      logger.info('Restoring custom templates...');
      const result = streamRestore(self, templatesFile, 'tar -xf - -C /opt/authentik', run, {
        timeoutMs: 30000,
      });
      if (result.ok) {
        restoredItems.push('custom templates');
        logger.success('Custom templates restored');
      } else {
        logger.warn(`Templates restore failed: ${result.stderr}`);
      }
    }

    // 5. Restore certificates
    const certsFile = join(restoreDir, 'certs.tar');
    if (existsSync(certsFile)) {
      logger.info('Restoring certificates...');
      const result = streamRestore(self, certsFile, 'tar -xf - -C /opt/authentik', run, {
        timeoutMs: 30000,
      });
      if (result.ok) {
        restoredItems.push('certificates');
        logger.success('Certificates restored');
      } else {
        logger.warn(`Certificate restore failed: ${result.stderr}`);
      }
    }

    // 6. Start all services back up
    logger.info('Starting Authentik services...');
    // escape-hatch: docker compose start (not systemd) — see stop above.
    const startResult = runAppCommand(self, `${COMPOSE} up -d`, run, { timeoutMs: 60000 });
    if (!startResult.ok) {
      throw new Error(`Failed to restart services: ${startResult.stderr}`);
    }

    // 7. Wait for API to come back up (Authentik will auto-apply Django migrations).
    // Preserve the original `curl -sf` readiness semantics exactly (ready = the
    // endpoint returns a non-error response) via a command probe.
    logger.info('Waiting for Authentik API...');
    const apiReady = await waitFor(
      () =>
        probe(
          self,
          {
            kind: 'command',
            command:
              'curl -sf --connect-timeout 3 --max-time 5 http://localhost:9000/api/v3/admin/version/',
          },
          run,
          { timeoutMs: 10000 },
        ).healthy,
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
      logger.warn('API did not become ready within 150s — services may still be starting');
    } else {
      logger.success('Authentik API is responding');
    }

    logger.success(`Restore complete: ${restoredItems.join(', ')}`);

    return {
      restored_items: restoredItems.length,
    };
  },
});
