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

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { type Alert, escalationPolicies, modules } from '../../db/schema';
import { runBuiltinCheckForMonitor } from '../../services/alerting/builtin-source';
import { loadModuleCoverage } from '../../services/alerting/coverage-source';
import { modulesInDeployWindow } from '../../services/alerting/deploy-hooks';
import { listMonitors } from '../../services/alerting/monitors';
import type { NotifyDeps } from '../../services/alerting/notifier';
import { listPeople, listPolicySteps, listRoutes } from '../../services/alerting/people';
import type { SuppressionTopology } from '../../services/alerting/suppression';
import { runSweep } from '../../services/alerting/sweep-runner';
import { mintDelivery } from '../../services/alerting/tokens';
import { loadNotificationTransport } from '../../services/alerting/transport-loader';
import { getModuleSystems } from '../../services/deployed-systems';
import { runModuleHealthCheck } from '../../services/health-runner';
import type { CommandResult } from '../types';

/** Grace window before a newly-fired alert may notify. */
const DEFAULT_GRACE_MS = 60_000;

/**
 * How long a reply token stays valid. A day is long enough that someone who
 * sees a page overnight can still act on it in the morning, and short enough
 * that a token found later is useless.
 */
const TOKEN_TTL_MS = 24 * 60 * 60_000;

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

/**
 * Assemble everything needed to page for one alert, or null when nobody can be.
 *
 * Returning null rather than an empty policy is deliberate: "no escalation
 * policy assigned" and "policy exists but nobody is eligible" are different
 * situations, and only the second is worth an escalation decision.
 */
function buildNotifyDeps(db: ReturnType<typeof getDb>, alert: Alert): NotifyDeps | null {
  if (!alert.escalationPolicyId) return null;

  const policy = db
    .select()
    .from(escalationPolicies)
    .where(eq(escalationPolicies.id, alert.escalationPolicyId))
    .get();
  if (!policy) return null;

  const steps = listPolicySteps(db, policy.id).map((step) => ({
    stepIndex: step.stepIndex,
    routeId: step.routeId,
    delayMinutes: step.delayMinutes,
  }));
  if (steps.length === 0) return null;

  const routeRows = listRoutes(db);
  const people = listPeople(db);

  return {
    steps,
    routes: new Map(
      routeRows.map((r) => [
        r.id,
        { id: r.id, severityFloor: r.severityFloor, enabled: r.enabled },
      ]),
    ),
    routeDetails: new Map(routeRows.map((r) => [r.id, r])),
    quietHoursByPerson: new Map(
      people
        .filter((p) => p.quietHoursStart && p.quietHoursEnd)
        .map((p) => [
          p.id,
          {
            personId: p.id,
            start: p.quietHoursStart,
            end: p.quietHoursEnd,
            timezone: p.timezone,
          },
        ]),
    ),
    bypassQuietHours: policy.bypassQuietHours,
    transportFor: (route) => loadNotificationTransport(db, route.transportModuleId),
    mintToken: (alertId, routeId) =>
      mintDelivery(db, {
        kind: 'alert',
        targetId: alertId,
        routeId,
        now: new Date(),
        ttlMs: TOKEN_TTL_MS,
      }).token,
    now: new Date(),
  };
}

export async function handleAlertsSweep(): Promise<CommandResult> {
  const db = getDb();
  const monitorRows = listMonitors(db);

  const suppressibleByMonitor = new Map(monitorRows.map((m) => [m.id, m.suppressible]));

  const report = await runSweep(db, monitorRows, {
    monitorDeps: {
      runModuleCheck: (moduleId: string) =>
        runModuleHealthCheck(moduleId, db, { unattended: true, noInteractive: true }),
      runBuiltinCheck: (category) => runBuiltinCheckForMonitor(category, db),
      loadModuleCoverage: () => loadModuleCoverage(db),
      now: () => new Date(),
      graceMs: DEFAULT_GRACE_MS,
    },
    loadTopology: () => loadTopology(db),
    loadDeployWindowModules: () => modulesInDeployWindow(db),
    isSuppressible: (alert) => suppressibleByMonitor.get(alert.monitorId) ?? true,
    notifyDepsFor: (alert) => buildNotifyDeps(db, alert),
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
  // Only shown when non-zero: a quiet sweep should stay quiet. But a delivery
  // that failed, was deferred, or was declined must never render as `0 notified`
  // and nothing else — that is indistinguishable from "nothing needed sending",
  // which is exactly how a transport that has stopped paging looks like a quiet
  // night (#450).
  if (report.deferred > 0) parts.push(`${report.deferred} deferred`);
  if (report.deferredDelivered > 0) parts.push(`${report.deferredDelivered} deferred-delivered`);
  if (report.failed > 0) parts.push(`${report.failed} FAILED`);
  if (report.noPolicy > 0) parts.push(`${report.noPolicy} no-policy`);

  const lines = [`alert sweep: ${parts.join(', ')}`];

  // The reason escalation declined is the single most useful fact when someone
  // asks "why was I not paged", so name it rather than aggregating it away.
  const skipped = Object.entries(report.skipped).sort(([, a], [, b]) => b - a);
  if (skipped.length > 0) {
    lines.push(`  not delivered: ${skipped.map(([r, n]) => `${r}×${n}`).join(', ')}`);
  }
  // The error itself, not just a count: the transport is loaded lazily inside
  // the send, so a capability that will not load produces no other record
  // anywhere — nothing ever reaches the transport's own logs.
  for (const failure of report.failures) {
    lines.push(`  FAILED ${failure}`);
  }
  if (report.noPolicy > 0) {
    lines.push(
      `  ${report.noPolicy} live alert(s) have no escalation policy — assign one with:\n    celilo escalation-policy assign <policy> <monitor>`,
    );
  }

  return { success: true, message: lines.join('\n') };
}
