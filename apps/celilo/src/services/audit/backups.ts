/**
 * Backup freshness drift check.
 *
 * For each installed module that declares an `on_backup` hook, looks
 * for a successful backup within the configured age threshold (default
 * 7 days). Modules without an `on_backup` hook are skipped — there's
 * nothing to back up. Modules with a hook but no recent backup get a
 * `drift` finding (informational; `system update` will create one
 * before mutating).
 *
 * Time is injected so tests can pin "now" deterministically.
 */

import type { ModuleManifest } from '../../manifest/schema';
import type { DriftFinding } from './types';

export interface InstalledModuleBackupInfo {
  id: string;
  manifest: ModuleManifest;
  /** Most recent successful backup timestamp (ms since epoch), or null. */
  lastSuccessfulBackupAt: number | null;
}

export interface BackupsAuditDeps {
  modules: InstalledModuleBackupInfo[];
  /** Age threshold in milliseconds. Default: 7 days. */
  staleAfterMs?: number;
  /** Defaults to `Date.now()`. */
  now?: () => number;
}

const DEFAULT_STALE_MS = 7 * 24 * 60 * 60 * 1000;

function moduleHasBackupHook(manifest: ModuleManifest): boolean {
  return Boolean(manifest.hooks?.on_backup);
}

function formatAge(ms: number): string {
  const days = Math.floor(ms / (24 * 60 * 60 * 1000));
  if (days >= 1) return `${days}d`;
  const hours = Math.floor(ms / (60 * 60 * 1000));
  if (hours >= 1) return `${hours}h`;
  const mins = Math.floor(ms / (60 * 1000));
  return `${mins}m`;
}

export async function auditBackups(deps: BackupsAuditDeps): Promise<DriftFinding[]> {
  const staleAfterMs = deps.staleAfterMs ?? DEFAULT_STALE_MS;
  const now = (deps.now ?? Date.now)();
  const findings: DriftFinding[] = [];

  for (const m of deps.modules) {
    if (!moduleHasBackupHook(m.manifest)) continue;

    if (m.lastSuccessfulBackupAt === null) {
      findings.push({
        category: 'backups',
        severity: 'drift',
        code: 'backup_missing',
        message: `${m.id}: no successful backup recorded`,
        remediation: `celilo backup create --module ${m.id}`,
        subject: m.id,
      });
      continue;
    }

    const age = now - m.lastSuccessfulBackupAt;
    if (age > staleAfterMs) {
      findings.push({
        category: 'backups',
        severity: 'drift',
        code: 'backup_stale',
        message: `${m.id}: last successful backup is ${formatAge(age)} old (threshold: ${formatAge(staleAfterMs)})`,
        remediation: `celilo backup create --module ${m.id}`,
        subject: m.id,
      });
    }
  }

  return findings;
}
