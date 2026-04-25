/**
 * System update command — orchestrates the audit-determined upgrade flow.
 *
 * Usage:
 *   celilo system update [--module <id>] [--no-backup] [--allow-destructive]
 *                        [--dry-run] [--json]
 *
 * Per CELILO_UPDATE Phase 4: runs `system audit` first, refuses on
 * BLOCKED, then walks each drifting module through
 * backup → upgrade → deploy → health, isolating failures to the
 * dependency subtree.
 *
 * This is a thin adapter — per Rule 10.5: parse args, compose deps,
 * call `runSystemUpdate`, format output, return. The real logic
 * lives in `services/update/orchestrator.ts`.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPABILITY_CONTRACT_VERSIONS } from '@celilo/capabilities';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { backups, moduleConfigs as moduleConfigsTbl, modules } from '../../db/schema';
import type { ModuleManifest } from '../../manifest/schema';
import { RegistryClient } from '../../registry/client';
import { runAudit } from '../../services/audit';
import { fetchLatestCliVersion } from '../../services/audit/cli-version';
import { makeJournalReader, readAppliedMigrations } from '../../services/audit/schema';
import { runAllHealthChecks, runModuleHealthCheck } from '../../services/health-runner';
import { buildModuleGraph } from '../../services/update/dep-graph';
import {
  type ModuleSnapshot,
  type OrchestratorOps,
  runSystemUpdate,
} from '../../services/update/orchestrator';
import type { SystemUpdateResult } from '../../services/update/types';
import { getFlag, hasFlag } from '../parser';
import type { CommandResult } from '../types';

function readInstalledCliVersion(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, '..', '..', '..', 'package.json'),
    join(process.cwd(), 'package.json'),
  ];
  for (const path of candidates) {
    if (existsSync(path)) {
      try {
        const pkg = JSON.parse(readFileSync(path, 'utf-8')) as { version?: string };
        if (pkg.version) return pkg.version;
      } catch {
        // try the next candidate
      }
    }
  }
  return '0.0.0';
}

function findMigrationsFolderSafe(): string | null {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [
      join(here, '..', '..', '..', 'drizzle'),
      join(process.cwd(), 'drizzle'),
      join(process.cwd(), 'apps', 'celilo', 'drizzle'),
    ];
    for (const c of candidates) {
      if (existsSync(join(c, 'meta', '_journal.json'))) return c;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Build a snapshot map from installed modules + registry lookups.
 *
 * `installedProvides` and `pendingRequires` come from the manifest
 * — `installedProvides` from the currently-deployed manifest in the
 * DB; `pendingRequires` from the manifest of the latest registry
 * version (so the version-aware skip can compare what the new code
 * needs against what the still-running provider has).
 *
 * Phase 4 V1: we don't yet fetch the new manifest from the registry
 * — that needs a registry endpoint that exposes the embedded
 * manifest.yml. Until that lands, `pendingRequires` is populated
 * from the *currently installed* manifest (so consumer compatibility
 * checks behave as "are the running versions still compatible?").
 * That degrades the skip logic to the pre-D3 behavior in mixed
 * cases but doesn't crash anything.
 */
async function buildSnapshots(
  db: ReturnType<typeof getDb>,
  installed: Array<typeof modules.$inferSelect>,
  registry: RegistryClient,
): Promise<Map<string, ModuleSnapshot>> {
  const snapshots = new Map<string, ModuleSnapshot>();
  for (const m of installed) {
    const manifest = m.manifestData as ModuleManifest;
    const provides: Record<string, string> = {};
    for (const p of manifest.provides?.capabilities ?? []) {
      provides[p.name] = p.version;
    }
    const requires: Record<string, string> = {};
    for (const r of manifest.requires?.capabilities ?? []) {
      requires[r.name] = r.version;
    }
    for (const r of manifest.optional?.capabilities ?? []) {
      requires[r.name] = r.version;
    }

    let latest: string | null = null;
    try {
      const entries = await registry.getIndex(m.id);
      const top = registry.latestVersion(entries);
      latest = top ? top.vers : null;
    } catch {
      // network error → leave null
    }

    snapshots.set(m.id, {
      id: m.id,
      installedVersion: m.version,
      latestVersion: latest,
      installedProvides: provides,
      pendingRequires: requires,
    });
  }
  // Suppress the unused-db warning while we don't yet need the parameter.
  // (Future revs read pending manifests from the DB cache.)
  void db;
  return snapshots;
}

/**
 * Live ops — wraps the existing per-module commands as functions the
 * orchestrator can call. V1: the upgrade and deploy steps call out to
 * `bun run` shells. Phase 4 polish (Phase 5) will replace these with
 * direct service calls.
 */
function buildOps(): OrchestratorOps {
  // Phase 4 placeholder — real upgrade/deploy/backup wiring lands in
  // Phase 5 alongside the runbook + e2e test. For now, V1 is a thin
  // shell that reports "not implemented" so `system update --dry-run`
  // works end-to-end (the `--dry-run` path doesn't call ops at all).
  return {
    backup: async (id, _updateId) => ({
      ok: false,
      error: `backup-create wiring lands in Phase 5; module ${id} skipped`,
    }),
    upgrade: async (id) => ({
      ok: false,
      error: `module-upgrade wiring lands in Phase 5; module ${id} skipped`,
    }),
    deploy: async (id) => ({
      ok: false,
      error: `module-deploy wiring lands in Phase 5; module ${id} skipped`,
    }),
    health: async (id) => {
      // We can call the existing health-runner directly today — that's
      // already a clean service.
      const db = getDb();
      const r = await runModuleHealthCheck(id, db);
      return { status: r.status, detail: r.error };
    },
    snapshotCeliloDb: async (_updateId) => ({
      ok: false,
      error: 'celilo-db snapshot wiring lands in Phase 5',
    }),
  };
}

function formatResult(result: SystemUpdateResult): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(`update ${result.updateId} → ${result.ok ? 'OK' : 'FAILED'}`);
  lines.push(`  audit verdict: ${result.audit.verdict}`);
  lines.push(
    `  self-update: ${result.selfUpdate.performed ? `${result.selfUpdate.from} → ${result.selfUpdate.to}` : `(${result.selfUpdate.reason})`}`,
  );
  lines.push(`  backups: ${result.backupsCreated ? 'created' : 'skipped'}`);
  lines.push('');
  for (const m of result.modules) {
    const tag =
      m.step === 'done' ? '✓' : m.step === 'failed' ? '✗' : m.step === 'skipped' ? '↳' : '?';
    const change =
      m.fromVersion === m.toVersion ? m.fromVersion : `${m.fromVersion} → ${m.toVersion}`;
    lines.push(`  ${tag} ${m.moduleId} (${change}) — ${m.step}`);
    if (m.error) lines.push(`      ${m.error}`);
    if (m.skipReason) lines.push(`      ${m.skipReason}`);
  }
  return lines.join('\n');
}

export async function handleSystemUpdate(
  _args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const json = hasFlag(flags, 'json');
  const dryRun = hasFlag(flags, 'dry-run');
  const noBackup = hasFlag(flags, 'no-backup');
  const allowDestructive = hasFlag(flags, 'allow-destructive');
  const onlyModule = getFlag(flags, 'module', '') || undefined;

  const db = getDb();
  const installed = db.select().from(modules).all();
  const deployedModules = installed.filter((m) => ['INSTALLED', 'VERIFIED'].includes(m.state));
  const registry = new RegistryClient();

  // Build the dep graph from installed manifests.
  const graph = buildModuleGraph(deployedModules.map((m) => m.manifestData as ModuleManifest));
  const snapshots = await buildSnapshots(db, deployedModules, registry);

  // Build audit deps. (Mostly mirrors system-audit.ts; could be refactored
  // into a shared helper in Phase 5.)
  const migrationsFolder = findMigrationsFolderSafe();
  const healthResults = await runAllHealthChecks(db);

  const latestBackupByModule = new Map<string, number>();
  try {
    const successfulBackups = db
      .select()
      .from(backups)
      .where(eq(backups.status, 'completed'))
      .all();
    for (const b of successfulBackups) {
      if (!b.moduleId || !b.completedAt) continue;
      const prev = latestBackupByModule.get(b.moduleId);
      const ts = b.completedAt.getTime();
      if (prev === undefined || ts > prev) latestBackupByModule.set(b.moduleId, ts);
    }
  } catch {
    // backups table missing on a fresh DB — fine.
  }

  const allConfigs = db.select().from(moduleConfigsTbl).all();
  const configsByModule = new Map<string, Record<string, unknown>>();
  for (const c of allConfigs) {
    const m = configsByModule.get(c.moduleId) ?? {};
    m[c.key] = c.valueJson ? JSON.parse(c.valueJson) : c.value;
    configsByModule.set(c.moduleId, m);
  }

  const auditDeps = {
    cliVersion: {
      installedVersion: readInstalledCliVersion(),
      fetcher: fetchLatestCliVersion,
    },
    schema: {
      journal: migrationsFolder ? makeJournalReader(migrationsFolder) : () => null,
      applied: readAppliedMigrations,
      db,
    },
    capabilityAbi: {
      modules: deployedModules.map((m) => ({
        id: m.id,
        manifest: m.manifestData as ModuleManifest,
      })),
    },
    terraformPlan: {
      modules: deployedModules.map((m) => ({
        id: m.id,
        terraformDir: existsSync(join(m.sourcePath, 'generated', 'terraform'))
          ? join(m.sourcePath, 'generated', 'terraform')
          : null,
      })),
      run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    },
    moduleVersions: {
      installed: deployedModules.map((m) => ({ id: m.id, version: m.version })),
      fetcher: async (id: string) => {
        const entries = await registry.getIndex(id);
        const top = registry.latestVersion(entries);
        return top ? { latest: top.vers } : { latest: null };
      },
    },
    moduleConfigs: {
      modules: deployedModules.map((m) => ({
        id: m.id,
        manifest: m.manifestData as ModuleManifest,
        configs: configsByModule.get(m.id) ?? {},
      })),
    },
    health: { results: healthResults },
    backups: {
      modules: deployedModules.map((m) => ({
        id: m.id,
        manifest: m.manifestData as ModuleManifest,
        lastSuccessfulBackupAt: latestBackupByModule.get(m.id) ?? null,
      })),
    },
  };

  if (dryRun) {
    const audit = await runAudit(auditDeps);
    const plan = {
      version: 1 as const,
      updateId: crypto.randomUUID(),
      audit,
      willSelfUpdate: false, // computed at run time; the dry-run preview is best-effort
      modules: deployedModules
        .filter((m) => {
          const snap = snapshots.get(m.id);
          return snap?.latestVersion && snap.latestVersion !== snap.installedVersion;
        })
        .map((m) => ({
          moduleId: m.id,
          fromVersion: m.version,
          toVersion: snapshots.get(m.id)?.latestVersion ?? m.version,
          dependsOn: [...(graph.edges.get(m.id) ?? [])],
        })),
      willBackup: !noBackup,
      destructiveTerraformBlocked: !allowDestructive,
    };
    return json
      ? { success: true, message: JSON.stringify(plan, null, 2), rawOutput: true }
      : {
          success: true,
          message: `dry-run: ${plan.modules.length} module(s) would be updated, backups=${plan.willBackup ? 'on' : 'off'}, allow-destructive=${allowDestructive}\n${plan.modules
            .map((m) => `  ▸ ${m.moduleId}: ${m.fromVersion} → ${m.toVersion}`)
            .join('\n')}`,
        };
  }

  // Suppress unused-import warning while ops are stubbed.
  void CAPABILITY_CONTRACT_VERSIONS;

  const ops = buildOps();

  const result = await runSystemUpdate({
    audit: auditDeps,
    graph,
    snapshots,
    ops,
    selfUpdate: {
      installedVersion: readInstalledCliVersion(),
      fetcher: fetchLatestCliVersion,
      updater: async () => ({
        ok: false,
        stderr: 'self-update wiring lands in Phase 5',
      }),
    },
    progress: { emit() {} },
    noBackup,
    allowDestructive,
    onlyModule,
  });

  if (json) {
    if (result.ok) {
      return { success: true, message: JSON.stringify(result, null, 2), rawOutput: true };
    }
    return { success: false, error: JSON.stringify(result, null, 2) };
  }

  if (result.ok) {
    return { success: true, message: formatResult(result) };
  }
  return {
    success: false,
    error: `${formatResult(result)}\n\none or more modules failed; see output above`,
  };
}
