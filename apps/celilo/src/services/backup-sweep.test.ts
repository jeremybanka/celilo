import { describe, expect, test } from 'bun:test';
import type { ModuleManifest } from '../manifest/schema';
import type { BackupSchedule } from './backup-schedule';
import {
  BACKUP_SWEEP_PATTERN,
  BACKUP_SWEEP_SUBSCRIBER,
  type BackupSweepDeps,
  type BackupSweepModule,
  ensureBackupSweepSubscriber,
  runBackupSweep,
} from './backup-sweep';
import { InFlightError } from './module-operations';

function moduleWith(id: string, schedule?: BackupSchedule): BackupSweepModule {
  const manifest = {
    id,
    hooks: { on_backup: { script: 'backup.ts' } },
    ...(schedule ? { backup: { schedule } } : {}),
  } as unknown as ModuleManifest;
  return { id, manifest };
}

function deps(
  modules: BackupSweepModule[],
  overrides: Partial<BackupSweepDeps> = {},
): BackupSweepDeps & { pruned: string[] } {
  const pruned: string[] = [];
  return {
    pruned,
    listEligible: () => modules,
    isDue: () => true,
    backup: async () => ({ success: true }),
    prune: async ({ id }) => {
      pruned.push(id);
    },
    ...overrides,
  };
}

describe('runBackupSweep', () => {
  test('backs up a module whose declared cadence is due', async () => {
    const d = deps([moduleWith('authentik', 'daily')]);
    const report = await runBackupSweep(d);

    expect(report.backedUp).toEqual(['authentik']);
    expect(report.failures).toEqual([]);
    expect(d.pruned).toEqual(['authentik']);
  });

  test('skips a module that is not yet due', async () => {
    const report = await runBackupSweep(
      deps([moduleWith('authentik', 'daily')], { isDue: () => false }),
    );

    expect(report.backedUp).toEqual([]);
    expect(report.skippedNotDue).toEqual(['authentik']);
  });

  test('never auto-backs-up an explicit manual schedule', async () => {
    const report = await runBackupSweep(deps([moduleWith('scratch', 'manual')]));

    expect(report.backedUp).toEqual([]);
    expect(report.skippedManual).toEqual(['scratch']);
  });

  test('an undeclared schedule is backed up, not treated as manual', async () => {
    // The regression this whole subsystem exists for: forgejo and signal
    // declare no `backup:` block and had never been backed up.
    const report = await runBackupSweep(deps([moduleWith('forgejo')]));

    expect(report.backedUp).toEqual(['forgejo']);
    expect(report.skippedManual).toEqual([]);
  });

  test('a held operation lock is a skip, not a failure, and stops the pass', async () => {
    const d = deps([moduleWith('authentik', 'daily'), moduleWith('forgejo', 'daily')], {
      backup: async () => {
        throw new InFlightError([]);
      },
    });
    const report = await runBackupSweep(d);

    expect(report.skippedLocked).toEqual(['authentik']);
    expect(report.failures).toEqual([]);
    expect(report.backedUp).toEqual([]);
    expect(d.pruned).toEqual([]);
  });

  test('a failed backup is recorded and the remaining modules still run', async () => {
    const report = await runBackupSweep(
      deps([moduleWith('authentik', 'daily'), moduleWith('forgejo', 'daily')], {
        backup: async (moduleId) =>
          moduleId === 'authentik' ? { success: false, error: 'hook exited 1' } : { success: true },
      }),
    );

    expect(report.failures).toEqual([{ moduleId: 'authentik', error: 'hook exited 1' }]);
    expect(report.backedUp).toEqual(['forgejo']);
  });

  test('a thrown storage error fails only that module', async () => {
    const report = await runBackupSweep(
      deps([moduleWith('authentik', 'daily'), moduleWith('forgejo', 'daily')], {
        backup: async (moduleId) => {
          if (moduleId === 'authentik') throw new Error('Storage not verified');
          return { success: true };
        },
      }),
    );

    expect(report.failures).toEqual([{ moduleId: 'authentik', error: 'Storage not verified' }]);
    expect(report.backedUp).toEqual(['forgejo']);
  });

  test('does not prune when a backup failed', async () => {
    const d = deps([moduleWith('authentik', 'daily')], {
      backup: async () => ({ success: false, error: 'nope' }),
    });
    await runBackupSweep(d);

    expect(d.pruned).toEqual([]);
  });
});

describe('ensureBackupSweepSubscriber', () => {
  test('registers the hourly sweep handler', () => {
    const calls: Array<{
      name: string;
      pattern: string;
      handler: string;
      registeredBy?: string;
    }> = [];
    ensureBackupSweepSubscriber({
      subscribe: (options) => calls.push(options),
    });

    expect(calls).toEqual([
      {
        name: BACKUP_SWEEP_SUBSCRIBER,
        pattern: BACKUP_SWEEP_PATTERN,
        handler: 'celilo backup sweep',
        registeredBy: 'celilo-backup',
      },
    ]);
    // 1h is the coarsest tick that can still serve an `hourly` cadence.
    expect(BACKUP_SWEEP_PATTERN).toBe('timer.tick.1h');
  });
});
