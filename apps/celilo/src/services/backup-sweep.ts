/**
 * The thing that actually runs backups on a schedule.
 *
 * A manifest's `backup.schedule` was decorative until this existed: the drift
 * audit reported staleness and `celilo module backup` needed a human. This is
 * the pass that makes a module declaring `daily` get backed up daily with
 * nobody watching.
 *
 * No new scheduling mechanism. Registered as an ordinary bus subscriber whose
 * handler is `celilo backup sweep` against `timer.tick.1h`, exactly like the
 * alerting sweep (`services/alerting/monitors.ts`) — the timer already exists,
 * already survives restarts, and already has retry and dedup. One hour is the
 * coarsest tick that can still serve an `hourly` cadence; `1d` cannot.
 *
 * Dependencies are injected so the pass itself tests with no database, no
 * storage, and no hook execution.
 */

import type { ModuleManifest } from '../manifest/schema';
import { type BackupSchedule, effectiveBackupSchedule } from './backup-schedule';
import { InFlightError } from './module-operations';

export const BACKUP_SWEEP_SUBSCRIBER = 'celilo-backup-sweep';
export const BACKUP_SWEEP_PATTERN = 'timer.tick.1h';

export interface SubscriberRegistrar {
  subscribe(options: {
    name: string;
    pattern: string;
    handler: string;
    registeredBy?: string;
  }): unknown;
}

/**
 * Idempotent: `bus.subscribe` upserts by name, so this is safe to call on
 * every module install and update.
 */
export function ensureBackupSweepSubscriber(bus: SubscriberRegistrar): void {
  bus.subscribe({
    name: BACKUP_SWEEP_SUBSCRIBER,
    pattern: BACKUP_SWEEP_PATTERN,
    handler: 'celilo backup sweep',
    registeredBy: 'celilo-backup',
  });
}

export interface BackupSweepModule {
  id: string;
  manifest: ModuleManifest;
}

export interface BackupSweepDeps {
  /** Installed modules that declare an `on_backup` hook. */
  listEligible(): BackupSweepModule[];
  isDue(moduleId: string, schedule: BackupSchedule): boolean;
  backup(moduleId: string): Promise<{ success: boolean; error?: string }>;
  /** Apply the module's declared retention. No-op when it declares none. */
  prune(module: BackupSweepModule): Promise<void>;
}

export interface BackupSweepReport {
  backedUp: string[];
  /** Explicit `schedule: manual` — the author opted out. */
  skippedManual: string[];
  skippedNotDue: string[];
  /** Another module operation held the lock. Not a failure; retried next tick. */
  skippedLocked: string[];
  failures: Array<{ moduleId: string; error: string }>;
}

export async function runBackupSweep(deps: BackupSweepDeps): Promise<BackupSweepReport> {
  const report: BackupSweepReport = {
    backedUp: [],
    skippedManual: [],
    skippedNotDue: [],
    skippedLocked: [],
    failures: [],
  };

  for (const module of deps.listEligible()) {
    const schedule = effectiveBackupSchedule(module.manifest);
    if (schedule === 'manual') {
      report.skippedManual.push(module.id);
      continue;
    }
    if (!deps.isDue(module.id, schedule)) {
      report.skippedNotDue.push(module.id);
      continue;
    }

    let result: { success: boolean; error?: string };
    try {
      result = await deps.backup(module.id);
    } catch (error) {
      // Refusing to run while a deploy/restore is in flight is correct, and a
      // scheduled run must not bypass it. The lock is global, so once it is
      // held every remaining module would refuse identically — stop the pass
      // rather than collect the same refusal N times. The next tick retries.
      if (error instanceof InFlightError) {
        report.skippedLocked.push(module.id);
        break;
      }
      // Everything else — an unverified storage destination, a missing default
      // — throws before a backup row exists. Record it against the module and
      // keep going; one module's failure must not cancel the rest.
      report.failures.push({
        moduleId: module.id,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    if (!result.success) {
      report.failures.push({ moduleId: module.id, error: result.error ?? 'backup failed' });
      continue;
    }

    report.backedUp.push(module.id);
    await deps.prune(module);
  }

  return report;
}
