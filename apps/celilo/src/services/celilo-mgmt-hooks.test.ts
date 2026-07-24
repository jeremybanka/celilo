/**
 * Behavior tests for the celilo-mgmt module's on_backup / on_restore
 * hooks (Phase 3 of openspec/specs/management-server-backup/spec.md).
 *
 * We import the hook scripts directly and call their handlers with a
 * synthesized HookContext, then assert on the side-effects (files
 * written to backup_dir / restore staging dirs). This catches
 * regressions in the hook bodies without spinning up the full
 * deploy/backup pipeline.
 *
 * What this DOESN'T test: invokeHook validation, end-to-end backup
 * envelope round-trip. Those live in backup-envelope-roundtrip.test.ts
 * and (eventually) a fresh-box e2e.
 */

import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { skipIntegration } from '../test-utils/integration-guard';

import type { HookContext } from '@celilo/capabilities';

// Hooks under test — imported via the scripts dir adjacent to the
// modules/celilo-mgmt/manifest.yml. The dynamic import keeps the test
// runnable from the apps/celilo working dir.
const HOOK_DIR = join(import.meta.dirname, '../../../../modules/celilo-mgmt/scripts');

interface BackupHookOutput {
  artifact_count: number;
  size_bytes: number;
  schema_version: string;
}
interface RestoreHookOutput {
  restored_items: number;
}

function buildLogger(): {
  logger: HookContext['logger'];
  messages: string[];
} {
  const messages: string[] = [];
  const logger: HookContext['logger'] = {
    info: (m: string) => messages.push(`info: ${m}`),
    warn: (m: string) => messages.push(`warn: ${m}`),
    error: (m: string) => messages.push(`error: ${m}`),
    success: (m: string) => messages.push(`success: ${m}`),
  };
  return { logger, messages };
}

function buildContext(extras: Record<string, unknown>): HookContext {
  const { logger } = buildLogger();
  return {
    logger,
    config: {
      db_path: '', // populated by caller via env
      hostname: 'test-mgmt',
      target_ip: '127.0.0.1',
      event_bus_socket: '',
      listen_port: 8123,
      dns_primary: '1.1.1.1',
      dns_fallback: '',
      network_dmz_subnet: '',
      network_app_subnet: '',
      network_secure_subnet: '',
      network_internal_subnet: '',
      ssh_public_key: '',
      install_docker: false,
      install_terraform: false,
    } as Record<string, unknown>,
    secrets: {},
    capabilities: {},
    debug: false,
    screenshotDir: '',
    ...extras,
  } as HookContext;
}

describe.skipIf(skipIntegration({ tools: ['wg'] }))('celilo-mgmt on_backup', () => {
  let dir: string;
  let backupDir: string;
  let crossModuleRoot: string;
  let dbPath: string;
  let keyPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'celilo-mgmt-backup-test-'));
    backupDir = join(dir, 'backup-dir');
    mkdirSync(backupDir, { recursive: true });
    crossModuleRoot = join(dir, 'cross-module-root');
    mkdirSync(join(crossModuleRoot, 'modules', 'caddy', 'terraform'), { recursive: true });
    writeFileSync(
      join(crossModuleRoot, 'modules', 'caddy', 'terraform', 'terraform.tfstate'),
      '{"state":"caddy"}',
    );
    writeFileSync(
      join(crossModuleRoot, 'index.json'),
      JSON.stringify({
        schemaVersion: '1.0',
        generatedAt: '2026-05-20T00:00:00Z',
        modules: [{ id: 'caddy', version: '0.0.1', terraformStateDir: 'modules/caddy/terraform' }],
      }),
    );

    dbPath = join(dir, 'celilo.db');
    // A REAL (minimal) SQLite DB. on_backup snapshots it via bun:sqlite
    // serialize(), which requires a valid database file — a plain byte blob
    // makes the serializer read a garbage page count and OOM. One table with a
    // row is enough to exercise the snapshot path.
    const seed = new Database(dbPath);
    seed.run('CREATE TABLE backup_probe (id INTEGER PRIMARY KEY, v TEXT)');
    seed.run("INSERT INTO backup_probe (v) VALUES ('hello')");
    seed.close();
    process.env.CELILO_DB_PATH = dbPath;

    keyPath = join(dir, 'master.key');
    writeFileSync(keyPath, 'fake-master-key-32-bytes-padding!');
    process.env.CELILO_MASTER_KEY_PATH = keyPath;
  });

  afterEach(() => {
    process.env.CELILO_DB_PATH = undefined;
    process.env.CELILO_MASTER_KEY_PATH = undefined;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it('writes celilo.db, master.key, machine-pool.json, and cross_module_state into backup_dir', async () => {
    const { default: hook } = await import(`${HOOK_DIR}/on_backup.ts`);
    const ctx = buildContext({
      backup_dir: backupDir,
      cross_module_root: crossModuleRoot,
    });
    const result = (await hook(ctx)) as BackupHookOutput;

    expect(existsSync(join(backupDir, 'celilo.db'))).toBe(true);
    expect(existsSync(join(backupDir, 'master.key'))).toBe(true);
    expect(existsSync(join(backupDir, 'machine-pool.json'))).toBe(true);
    expect(
      existsSync(
        join(backupDir, 'cross_module_state', 'modules', 'caddy', 'terraform', 'terraform.tfstate'),
      ),
    ).toBe(true);
    expect(existsSync(join(backupDir, 'cross_module_state', 'index.json'))).toBe(true);

    expect(result.schema_version).toBe('1.1');
    expect(result.artifact_count).toBeGreaterThan(0);
    expect(result.size_bytes).toBeGreaterThan(0);
  });

  it('captures LEAN module source (excludes generated/, node_modules/, large build artifacts)', async () => {
    // stateDir = dirname(db_path) = dir; on_backup reads dir/modules/<id>.
    const modSrc = join(dir, 'modules', 'caddy');
    mkdirSync(join(modSrc, 'scripts', 'node_modules', '@celilo'), { recursive: true });
    mkdirSync(join(modSrc, 'generated', 'terraform'), { recursive: true });
    mkdirSync(join(modSrc, 'ansible', 'files'), { recursive: true });
    writeFileSync(join(modSrc, 'manifest.yml'), 'id: caddy');
    writeFileSync(join(modSrc, 'scripts', 'hook.ts'), '// hook');
    writeFileSync(join(modSrc, 'generated', 'terraform', 'main.tf'), 'resource {}');
    writeFileSync(join(modSrc, 'scripts', 'node_modules', '@celilo', 'dep.js'), '// vendored');
    // A >2MB "compiled binary" sitting in source — must be skipped by size.
    writeFileSync(join(modSrc, 'ansible', 'files', 'server-bin'), Buffer.alloc(3 * 1024 * 1024));

    const { default: hook } = await import(`${HOOK_DIR}/on_backup.ts`);
    await hook(buildContext({ backup_dir: backupDir, cross_module_root: crossModuleRoot }));

    // Source files captured...
    expect(existsSync(join(backupDir, 'module_src', 'caddy', 'manifest.yml'))).toBe(true);
    expect(existsSync(join(backupDir, 'module_src', 'caddy', 'scripts', 'hook.ts'))).toBe(true);
    // ...but build/vendored content excluded (keeps the backup small enough to
    // not OOM the in-memory tar+encrypt — turnip's full dirs were ~1.6GB).
    expect(existsSync(join(backupDir, 'module_src', 'caddy', 'generated'))).toBe(false);
    expect(existsSync(join(backupDir, 'module_src', 'caddy', 'scripts', 'node_modules'))).toBe(
      false,
    );
    expect(
      existsSync(join(backupDir, 'module_src', 'caddy', 'ansible', 'files', 'server-bin')),
    ).toBe(false);
  });

  it('machine-pool.json is valid JSON (array)', async () => {
    const { default: hook } = await import(`${HOOK_DIR}/on_backup.ts`);
    await hook(buildContext({ backup_dir: backupDir, cross_module_root: crossModuleRoot }));

    const machinePool = JSON.parse(readFileSync(join(backupDir, 'machine-pool.json'), 'utf-8'));
    expect(Array.isArray(machinePool)).toBe(true);
  });

  it('proceeds (with a warning) when cross_module_root is missing', async () => {
    const { default: hook } = await import(`${HOOK_DIR}/on_backup.ts`);
    const result = (await hook(
      buildContext({ backup_dir: backupDir }), // no cross_module_root
    )) as BackupHookOutput;

    expect(existsSync(join(backupDir, 'celilo.db'))).toBe(true);
    expect(existsSync(join(backupDir, 'cross_module_state'))).toBe(false);
    expect(result.schema_version).toBe('1.1');
  });

  it('proceeds (with a warning) when master.key is missing on disk', async () => {
    rmSync(keyPath);
    const { default: hook } = await import(`${HOOK_DIR}/on_backup.ts`);
    const result = (await hook(
      buildContext({ backup_dir: backupDir, cross_module_root: crossModuleRoot }),
    )) as BackupHookOutput;

    expect(existsSync(join(backupDir, 'master.key'))).toBe(false);
    expect(existsSync(join(backupDir, 'celilo.db'))).toBe(true);
    expect(result.artifact_count).toBeGreaterThan(0);
  });
});

describe.skipIf(skipIntegration({ tools: ['wg'] }))('celilo-mgmt on_restore', () => {
  let dir: string;
  let restoreDir: string;
  let crossModuleWriteRoot: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'celilo-mgmt-restore-test-'));
    restoreDir = join(dir, 'restore-dir');
    mkdirSync(restoreDir, { recursive: true });
    crossModuleWriteRoot = join(dir, 'cross-module-write-root');
    mkdirSync(crossModuleWriteRoot, { recursive: true });
  });

  afterEach(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  function plantArtifact(): void {
    writeFileSync(join(restoreDir, 'celilo.db'), 'restored-db-bytes');
    writeFileSync(join(restoreDir, 'master.key'), 'restored-master-key');
    writeFileSync(join(restoreDir, 'machine-pool.json'), '[]');
    mkdirSync(join(restoreDir, 'cross_module_state', 'modules', 'caddy', 'terraform'), {
      recursive: true,
    });
    writeFileSync(
      join(restoreDir, 'cross_module_state', 'modules', 'caddy', 'terraform', 'terraform.tfstate'),
      '{"state":"caddy-restored"}',
    );
    mkdirSync(join(restoreDir, 'cross_module_state', 'modules', 'homebridge', 'terraform'), {
      recursive: true,
    });
    writeFileSync(
      join(
        restoreDir,
        'cross_module_state',
        'modules',
        'homebridge',
        'terraform',
        'terraform.tfstate',
      ),
      '{"state":"homebridge-restored"}',
    );
  }

  it('moves cross-module terraform state into cross_module_write_root for the framework apply', async () => {
    plantArtifact();
    const { default: hook } = await import(`${HOOK_DIR}/on_restore.ts`);
    const result = (await hook(
      buildContext({
        restore_dir: restoreDir,
        schema_version: '1.0',
        cross_module_write_root: crossModuleWriteRoot,
      }),
    )) as RestoreHookOutput;

    expect(
      existsSync(join(crossModuleWriteRoot, 'modules', 'caddy', 'terraform', 'terraform.tfstate')),
    ).toBe(true);
    expect(
      existsSync(
        join(crossModuleWriteRoot, 'modules', 'homebridge', 'terraform', 'terraform.tfstate'),
      ),
    ).toBe(true);

    // 2 cross-module modules + 2 system files (db + master.key)
    expect(result.restored_items).toBe(4);
  });

  it('stages celilo.db + master.key under restore_dir/system/ for Phase 4 wrapper', async () => {
    plantArtifact();
    const { default: hook } = await import(`${HOOK_DIR}/on_restore.ts`);
    await hook(
      buildContext({
        restore_dir: restoreDir,
        schema_version: '1.0',
        cross_module_write_root: crossModuleWriteRoot,
      }),
    );

    expect(existsSync(join(restoreDir, 'system', 'celilo.db'))).toBe(true);
    expect(existsSync(join(restoreDir, 'system', 'master.key'))).toBe(true);
    expect(readFileSync(join(restoreDir, 'system', 'celilo.db'), 'utf-8')).toBe(
      'restored-db-bytes',
    );
  });

  it('skips cross-module restore (with a warning) when cross_module_write_root is missing', async () => {
    plantArtifact();
    const { default: hook } = await import(`${HOOK_DIR}/on_restore.ts`);
    const result = (await hook(
      buildContext({ restore_dir: restoreDir, schema_version: '1.0' }), // no cross_module_write_root
    )) as RestoreHookOutput;

    // Only system files staged; cross-module skipped.
    expect(result.restored_items).toBe(2);
    expect(existsSync(join(restoreDir, 'system', 'celilo.db'))).toBe(true);
  });

  it('tolerates an artifact with no cross_module_state/ subdir', async () => {
    // No plantArtifact call's cross-module branch — write only system files.
    writeFileSync(join(restoreDir, 'celilo.db'), 'db');
    writeFileSync(join(restoreDir, 'master.key'), 'key');
    const { default: hook } = await import(`${HOOK_DIR}/on_restore.ts`);
    const result = (await hook(
      buildContext({
        restore_dir: restoreDir,
        schema_version: '1.0',
        cross_module_write_root: crossModuleWriteRoot,
      }),
    )) as RestoreHookOutput;

    expect(result.restored_items).toBe(2);
  });
});
