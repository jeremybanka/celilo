/**
 * Authentik Backup Hook
 *
 * Backs up:
 * 1. PostgreSQL database via pg_dump (through Docker Compose)
 * 2. Media files (custom branding, icons)
 * 3. Custom templates
 * 4. Certificates
 *
 * Artifacts are written to the backup_dir provided by Conductor.
 * Conductor handles archiving, encryption, and upload.
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'on_backup'
 * for typed return values. The contract requires
 * `{ artifact_count: number, size_bytes: number, schema_version: string }`
 * — TypeScript catches missing fields at the call site.
 */

import { execSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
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

export default defineHook<AuthentikConfig, [], [], 'on_backup'>({
  hook: 'on_backup',
  requires: [],
  handler: async (ctx) => {
    const { config, logger } = ctx;
    // backup_dir is a contract input — typed via TypedHookContext's
    // index signature.
    const backupDir = ctx.backup_dir as string;

    const containerIp = String(
      (config as unknown as Record<string, unknown>).container_ip || '',
    ).split('/')[0];
    if (!containerIp) {
      throw new Error('No container IP configured');
    }

    if (!backupDir) {
      throw new Error('No backup_dir provided');
    }

    const sshTarget = `root@${containerIp}`;
    let artifactCount = 0;
    let totalSize = 0;

    // 1. Dump PostgreSQL database
    logger.info('Dumping PostgreSQL database...');
    const pgDumpFile = join(backupDir, 'authentik.sql');
    const pgResult = run(
      `ssh -o ConnectTimeout=10 -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshTarget} "docker compose -f /opt/authentik/docker-compose.yml exec -T postgresql pg_dump -U authentik -d authentik" > "${pgDumpFile}"`,
      120000,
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
    const mediaResult = run(
      `ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshTarget} "tar -cf - -C /opt/authentik media 2>/dev/null" > "${mediaFile}"`,
      30000,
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
    const templatesResult = run(
      `ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshTarget} "tar -cf - -C /opt/authentik custom-templates 2>/dev/null" > "${templatesFile}"`,
      30000,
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
    const certsResult = run(
      `ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshTarget} "tar -cf - -C /opt/authentik certs 2>/dev/null" > "${certsFile}"`,
      30000,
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
    const versionResult = run(
      `ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshTarget} "docker compose -f /opt/authentik/docker-compose.yml exec -T postgresql psql -U authentik -d authentik -t -c \\"SELECT MAX(applied) FROM django_migrations;\\"" 2>/dev/null`,
      10000,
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
