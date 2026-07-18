/**
 * Authentik Backup Hook
 *
 * Backs up:
 * 1. PostgreSQL database via pg_dump (through Docker Compose)
 * 2. Media files (custom branding, icons)
 * 3. Custom templates
 * 4. Certificates
 *
 * Artifacts are written to the backup_dir provided by Celilo.
 * Celilo handles archiving, encryption, and upload. Binary artifacts stream to
 * the backup dir through the streaming primitives' local-shell redirect
 * (binary-safe — never captured in JS).
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'on_backup'
 * for typed return values. The contract requires
 * `{ artifact_count: number, size_bytes: number, schema_version: string }`
 * — TypeScript catches missing fields at the call site.
 */

import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { defineHook, execRunner, runAppCommand, streamBackup } from '@celilo/capabilities';
import type { AuthentikConfig } from '../celilo/types';

const COMPOSE = 'docker compose -f /opt/authentik/docker-compose.yml';

export default defineHook<AuthentikConfig, [], [], 'on_backup'>({
  hook: 'on_backup',
  requires: [],
  handler: async (ctx) => {
    const { systems, logger } = ctx;
    const run = execRunner;
    // backup_dir is a contract input — typed via TypedHookContext's
    // index signature.
    const backupDir = ctx.backup_dir as string;

    const self = systems[0];
    if (!self) {
      throw new Error('No deployed system found');
    }
    if (!backupDir) {
      throw new Error('No backup_dir provided');
    }

    let artifactCount = 0;
    let totalSize = 0;

    // 1. Dump PostgreSQL database
    logger.info('Dumping PostgreSQL database...');
    const pgDumpFile = join(backupDir, 'authentik.sql');
    const pgResult = streamBackup(
      self,
      `${COMPOSE} exec -T postgresql pg_dump -U authentik -d authentik`,
      pgDumpFile,
      run,
      { timeoutMs: 120000 },
    );

    if (!pgResult.ok) {
      throw new Error(`PostgreSQL dump failed: ${pgResult.stderr}`);
    }

    if (existsSync(pgDumpFile) && statSync(pgDumpFile).size > 0) {
      totalSize += statSync(pgDumpFile).size;
      artifactCount++;
      logger.info(`PostgreSQL dump: ${(statSync(pgDumpFile).size / 1024).toFixed(0)} KB`);
    } else {
      throw new Error('PostgreSQL dump produced empty file');
    }

    // 2. Back up media directory
    logger.info('Backing up media files...');
    const mediaFile = join(backupDir, 'media.tar');
    const mediaResult = streamBackup(
      self,
      'tar -cf - -C /opt/authentik media 2>/dev/null',
      mediaFile,
      run,
      { timeoutMs: 30000 },
    );

    if (mediaResult.ok && existsSync(mediaFile) && statSync(mediaFile).size > 0) {
      totalSize += statSync(mediaFile).size;
      artifactCount++;
      logger.info(`Media archive: ${(statSync(mediaFile).size / 1024).toFixed(0)} KB`);
    } else {
      logger.warn('No media files to back up (or directory empty)');
    }

    // 3. Back up custom templates
    logger.info('Backing up custom templates...');
    const templatesFile = join(backupDir, 'custom-templates.tar');
    const templatesResult = streamBackup(
      self,
      'tar -cf - -C /opt/authentik custom-templates 2>/dev/null',
      templatesFile,
      run,
      { timeoutMs: 30000 },
    );

    if (templatesResult.ok && existsSync(templatesFile) && statSync(templatesFile).size > 0) {
      totalSize += statSync(templatesFile).size;
      artifactCount++;
      logger.info(`Templates archive: ${(statSync(templatesFile).size / 1024).toFixed(0)} KB`);
    } else {
      logger.warn('No custom templates to back up (or directory empty)');
    }

    // 4. Back up certificates
    logger.info('Backing up certificates...');
    const certsFile = join(backupDir, 'certs.tar');
    const certsResult = streamBackup(
      self,
      'tar -cf - -C /opt/authentik certs 2>/dev/null',
      certsFile,
      run,
      { timeoutMs: 30000 },
    );

    if (certsResult.ok && existsSync(certsFile) && statSync(certsFile).size > 0) {
      totalSize += statSync(certsFile).size;
      artifactCount++;
      logger.info(`Certificates archive: ${(statSync(certsFile).size / 1024).toFixed(0)} KB`);
    } else {
      logger.warn('No certificates to back up (or directory empty)');
    }

    // Get schema version from PostgreSQL (Authentik stores its own migration state)
    let schemaVersion = '';
    // escape-hatch: read Authentik's Django migration head via the psql CLI in
    // the postgres container; no HTTP API exposes it.
    const versionResult = runAppCommand(
      self,
      `${COMPOSE} exec -T postgresql psql -U authentik -d authentik -t -c "SELECT MAX(applied) FROM django_migrations;" 2>/dev/null`,
      run,
      { timeoutMs: 10000 },
    );
    if (versionResult.ok && versionResult.stdout.trim()) {
      schemaVersion = versionResult.stdout.trim();
    }

    logger.success(
      `Backup complete: ${artifactCount} artifacts, ${(totalSize / 1024).toFixed(0)} KB total`,
    );

    return {
      artifact_count: artifactCount,
      size_bytes: totalSize,
      schema_version: schemaVersion,
    };
  },
});
