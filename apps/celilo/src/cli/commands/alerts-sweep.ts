/**
 * `celilo alerts sweep` — one pass of the alerting loop.
 *
 * Invoked by the event-bus dispatcher on `timer.tick.5m`, not by a human. It
 * is a normal command so the dispatcher's existing subprocess isolation,
 * retry, and timeout apply unchanged — the sweep gets those for free rather
 * than reimplementing them.
 *
 * Thin adapter (Rule 10.5): compose the real dependencies, call runSweep,
 * report counts.
 */

import { getDb } from '../../db/client';
import { modules } from '../../db/schema';
import { runBuiltinCheckForMonitor } from '../../services/alerting/builtin-source';
import { loadModuleCoverage } from '../../services/alerting/coverage-source';
import { listMonitors } from '../../services/alerting/monitors';
import type { SuppressionTopology } from '../../services/alerting/suppression';
import { runSweep } from '../../services/alerting/sweep-runner';
import { getModuleSystems } from '../../services/deployed-systems';
import { runModuleHealthCheck } from '../../services/health-runner';
import type { CommandResult } from '../types';

/** Grace window before a newly-fired alert may notify. */
const DEFAULT_GRACE_MS = 60_000;

/**
 * Deployment topology for suppression, read once per sweep.
 *
 * Derived from what celilo already records — asking an operator to restate it
 * would guarantee it drifts, and a stale suppression graph hides real
 * failures rather than merely being untidy.
 */
function loadTopology(db: ReturnType<typeof getDb>): SuppressionTopology {
  const moduleRows = db.select({ id: modules.id }).from(modules).all();
  const moduleSystems = moduleRows.flatMap((module) =>
    getModuleSystems(module.id, db).map((system) => ({
      moduleId: module.id,
      hostname: system.hostname,
      zone: system.zone,
      infraType: system.infrastructure.type,
    })),
  );
  // Zone-capability providers are wired in a follow-up; an empty list means
  // only the machine edge is active, which is the MVP scope.
  return { moduleSystems, zoneProviders: [] };
}

export async function handleAlertsSweep(): Promise<CommandResult> {
  const db = getDb();
  const monitorRows = listMonitors(db);

  const suppressibleByMonitor = new Map(monitorRows.map((m) => [m.id, m.suppressible]));

  const report = await runSweep(db, monitorRows, {
    monitorDeps: {
      runModuleCheck: (moduleId: string) =>
        runModuleHealthCheck(moduleId, db, { unattended: true, noInteractive: true }),
      runBuiltinCheck: (category) => runBuiltinCheckForMonitor(category),
      loadModuleCoverage: () => loadModuleCoverage(db),
      now: () => new Date(),
      graceMs: DEFAULT_GRACE_MS,
    },
    loadTopology: () => loadTopology(db),
    // Deploy windows are emitted by the deploy path in a follow-up task.
    loadDeployWindowModules: () => new Set<string>(),
    isSuppressible: (alert) => suppressibleByMonitor.get(alert.monitorId) ?? true,
    // Notification wiring lands with the person/route CLI; until routes exist
    // there is nobody to page, and the sweep still does everything else.
    notifyDepsFor: () => null,
    now: () => new Date(),
  });

  const parts = [
    `${report.monitorsRun} run`,
    `${report.monitorsErrored} errored`,
    `${report.promoted} promoted`,
    `${report.suppressed} suppressed`,
    `${report.unsuppressed} unsuppressed`,
    `${report.notified} notified`,
  ];
  return { success: true, message: `alert sweep: ${parts.join(', ')}` };
}
