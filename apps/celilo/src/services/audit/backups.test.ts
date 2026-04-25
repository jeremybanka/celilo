import { describe, expect, test } from 'bun:test';
import type { ModuleManifest } from '../../manifest/schema';
import { type InstalledModuleBackupInfo, auditBackups } from './backups';

const NOW = new Date('2026-04-25T00:00:00Z').getTime();
const ONE_DAY = 24 * 60 * 60 * 1000;

function makeModule(
  id: string,
  hasBackupHook: boolean,
  lastSuccessfulBackupAt: number | null,
): InstalledModuleBackupInfo {
  const manifest = {
    id,
    name: id,
    version: '1.0.0',
    celilo_contract: '1.0',
    hooks: hasBackupHook ? { on_backup: { script: './backup.ts' } } : {},
  } as unknown as ModuleManifest;
  return { id, manifest, lastSuccessfulBackupAt };
}

describe('auditBackups', () => {
  test('skips modules without an on_backup hook', async () => {
    const result = await auditBackups({
      modules: [makeModule('caddy', false, null)],
      now: () => NOW,
    });
    expect(result).toEqual([]);
  });

  test('reports missing backup for module with hook but no record', async () => {
    const result = await auditBackups({
      modules: [makeModule('lunacycle', true, null)],
      now: () => NOW,
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      category: 'backups',
      severity: 'drift',
      code: 'backup_missing',
      subject: 'lunacycle',
    });
  });

  test('no finding when backup is younger than threshold', async () => {
    const result = await auditBackups({
      modules: [makeModule('lunacycle', true, NOW - 3 * ONE_DAY)],
      now: () => NOW,
    });
    expect(result).toEqual([]);
  });

  test('drift when backup is older than default 7-day threshold', async () => {
    const result = await auditBackups({
      modules: [makeModule('lunacycle', true, NOW - 10 * ONE_DAY)],
      now: () => NOW,
    });

    expect(result).toHaveLength(1);
    expect(result[0].code).toBe('backup_stale');
    expect(result[0].message).toContain('10d');
  });

  test('honors custom staleAfterMs', async () => {
    const result = await auditBackups({
      modules: [makeModule('lunacycle', true, NOW - 2 * ONE_DAY)],
      staleAfterMs: ONE_DAY, // 1 day
      now: () => NOW,
    });

    expect(result).toHaveLength(1);
    expect(result[0].code).toBe('backup_stale');
  });

  test('mixed report across multiple modules', async () => {
    const result = await auditBackups({
      modules: [
        makeModule('caddy', false, null), // skipped
        makeModule('lunacycle', true, NOW - 3 * ONE_DAY), // fresh
        makeModule('authentik', true, null), // missing
        makeModule('homebridge', true, NOW - 30 * ONE_DAY), // stale
      ],
      now: () => NOW,
    });

    expect(result).toHaveLength(2);
    expect(result.map((f) => f.subject).sort()).toEqual(['authentik', 'homebridge']);
  });
});
