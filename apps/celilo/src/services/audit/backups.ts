/**
 * Backup freshness drift check.
 *
 * For each installed module that declares an `on_backup` hook,
 * decides whether the most recent successful backup is too old based
 * on the module's declared `manifest.backup.schedule`. Each schedule
 * tier has a threshold with a small grace window so a slightly-late
 * scheduled run doesn't flag drift on every audit.
 *
 * Modules without an `on_backup` hook are skipped — there's nothing
 * to back up. Modules whose schedule is `manual` (or unset) skip the
 * staleness check (the user decides cadence) but still get a
 * `backup_missing` finding if no backup has ever been recorded.
 *
 * Time is injected so tests can pin "now" deterministically.
 */

import type { ModuleManifest } from '../../manifest/schema';
import type { DriftFinding } from './types';

export interface InstalledModuleBackupInfo {
  id: string;
  /** Lifecycle state — non-deployed modules have nothing to back up. */
  state: string;
  manifest: ModuleManifest;
  /** Most recent successful backup timestamp (ms since epoch), or null. */
  lastSuccessfulBackupAt: number | null;
}

export interface BackupsAuditDeps {
  modules: InstalledModuleBackupInfo[];
  /**
   * Test-only override: forces this threshold for every module,
   * ignoring `manifest.backup.schedule`. Production code never sets
   * this — schedule-based thresholds are the right behavior.
   */
  staleAfterMs?: number;
  /** Defaults to `Date.now()`. */
  now?: () => number;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * Schedule → stale threshold. Each tier gets a grace window so a
 * legitimately-just-late run doesn't trip the audit:
 *
 * - hourly  → 2h   (1h cadence + 1h grace)
 * - daily   → 25h  (24h + 1h grace)
 * - weekly  → 8d   (7d + 1d grace)
 * - monthly → 32d  (~30d + 2d grace)
 * - manual  → null (no staleness check; user-driven cadence)
 *
 * `undefined` (no `backup:` block in manifest) is treated as
 * `manual` — author opted out of declaring a cadence.
 */
const SCHEDULE_THRESHOLDS = {
  hourly: 2 * HOUR,
  daily: 25 * HOUR,
  weekly: 8 * DAY,
  monthly: 32 * DAY,
  manual: null,
} as const;

type ScheduleKey = keyof typeof SCHEDULE_THRESHOLDS;

function moduleHasBackupHook(manifest: ModuleManifest): boolean {
  return Boolean(manifest.hooks?.on_backup);
}

function scheduleFor(manifest: ModuleManifest): ScheduleKey {
  const s = manifest.backup?.schedule;
  if (s === 'hourly' || s === 'daily' || s === 'weekly' || s === 'monthly') return s;
  return 'manual';
}

function thresholdFor(manifest: ModuleManifest, override: number | undefined): number | null {
  if (override !== undefined) return override;
  return SCHEDULE_THRESHOLDS[scheduleFor(manifest)];
}

function formatAge(ms: number): string {
  const days = Math.floor(ms / DAY);
  if (days >= 1) return `${days}d`;
  const hours = Math.floor(ms / HOUR);
  if (hours >= 1) return `${hours}h`;
  const mins = Math.floor(ms / (60 * 1000));
  return `${mins}m`;
}

const DEPLOYED_STATES = new Set(['INSTALLED', 'VERIFIED']);

export async function auditBackups(deps: BackupsAuditDeps): Promise<DriftFinding[]> {
  const now = (deps.now ?? Date.now)();
  const findings: DriftFinding[] = [];

  for (const m of deps.modules) {
    if (!moduleHasBackupHook(m.manifest)) continue;
    // Non-deployed modules have no live state to back up. Surfacing
    // a "no successful backup recorded" finding for an IMPORTED
    // module is just noise — the operator hasn't deployed yet, so
    // there's nothing to lose. Skip them entirely from the backup
    // audit.
    if (!DEPLOYED_STATES.has(m.state)) continue;

    if (m.lastSuccessfulBackupAt === null) {
      findings.push({
        category: 'backups',
        severity: 'drift',
        code: 'backup_missing',
        message: `${m.id}: no successful backup recorded (schedule: ${scheduleFor(m.manifest)})`,
        remediation: `celilo backup create ${m.id} --force`,
        actionable: true,
        subject: m.id,
      });
      continue;
    }

    const threshold = thresholdFor(m.manifest, deps.staleAfterMs);
    if (threshold === null) continue; // manual cadence — staleness is user-defined

    const age = now - m.lastSuccessfulBackupAt;
    if (age > threshold) {
      findings.push({
        category: 'backups',
        severity: 'drift',
        code: 'backup_stale',
        message: `${m.id}: last successful backup is ${formatAge(age)} old (schedule: ${scheduleFor(m.manifest)}, threshold: ${formatAge(threshold)})`,
        remediation: `celilo backup create ${m.id} --force`,
        actionable: true,
        subject: m.id,
      });
    }
  }

  return findings;
}
