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
 * database, Authentik will auto-apply any needed migrations on startup.
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'on_restore'
 * for the typed `{ restored_items: number }` return shape.
 */

import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defineHook } from '@conductor/capabilities';
import type { AuthentikConfig } from '../conductor/types';

function run(
  cmd: string,
  timeoutMs = 30000,
): { ok: boolean; stdout: string; stderr: string } {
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

export default defineHook<AuthentikConfig, [], [], 'on_restore'>({
  hook: 'on_restore',
  requires: [],
  handler: async (ctx) => {
    const { config, logger } = ctx;
    const restoreDir = ctx.restore_dir as string;
    const schemaVersion = (ctx.schema_version as string) || '';

    const containerIp = String(
      (config as unknown as Record<string, unknown>).container_ip || '',
    ).split('/')[0];
    if (!containerIp) {
      throw new Error('No container IP configured');
    }

    if (!restoreDir) {
      throw new Error('No restore_dir provided');
    }

    const sshTarget = `root@${containerIp}`;
    const compose = 'docker compose -f /opt/authentik/docker-compose.yml';
    const restoredItems: string[] = [];

    if (schemaVersion) {
      logger.info(`Restoring from backup (schema version: ${schemaVersion})`);
    }

    // 1. Stop Authentik server and worker (keep PostgreSQL and Redis running for restore)
    logger.info('Stopping Authentik services...');
    const stopResult = run(
      `ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshTarget} "${compose} stop server worker"`,
      30000,
    );
    if (!stopResult.ok) {
      logger.warn(`Failed to stop services cleanly: ${stopResult.stderr}`);
    }

    // 2. Restore PostgreSQL database
    const pgDumpFile = join(restoreDir, 'authentik.sql');
    if (existsSync(pgDumpFile)) {
      logger.info('Restoring PostgreSQL database...');

      // Drop and recreate the database
      const dropResult = run(
        `ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshTarget} "${compose} exec -T postgresql psql -U authentik -d postgres -c 'DROP DATABASE IF EXISTS authentik;' -c 'CREATE DATABASE authentik OWNER authentik;'"`,
        30000,
      );
      if (!dropResult.ok) {
        throw new Error(`Failed to recreate database: ${dropResult.stderr}`);
      }

      // Restore from dump
      const restoreResult = run(
        `cat "${pgDumpFile}" | ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshTarget} "${compose} exec -T postgresql psql -U authentik -d authentik"`,
        120000,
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
      const result = run(
        `cat "${mediaFile}" | ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshTarget} "tar -xf - -C /opt/authentik"`,
        30000,
      );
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
      const result = run(
        `cat "${templatesFile}" | ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshTarget} "tar -xf - -C /opt/authentik"`,
        30000,
      );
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
      const result = run(
        `cat "${certsFile}" | ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshTarget} "tar -xf - -C /opt/authentik"`,
        30000,
      );
      if (result.ok) {
        restoredItems.push('certificates');
        logger.success('Certificates restored');
      } else {
        logger.warn(`Certificate restore failed: ${result.stderr}`);
      }
    }

    // 6. Start all services back up
    logger.info('Starting Authentik services...');
    const startResult = run(
      `ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshTarget} "${compose} up -d"`,
      60000,
    );
    if (!startResult.ok) {
      throw new Error(`Failed to restart services: ${startResult.stderr}`);
    }

    // 7. Wait for API to come back up (Authentik will auto-apply Django migrations)
    logger.info('Waiting for Authentik API...');
    let apiReady = false;
    for (let i = 0; i < 30; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      const check = run(
        `ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshTarget} "curl -sf --connect-timeout 3 --max-time 5 http://localhost:9000/api/v3/admin/version/"`,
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
