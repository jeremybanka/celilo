/**
 * The alerting loop end to end, against a real database.
 *
 * The unit tests each prove one decision in isolation. This proves they compose:
 * a failing check becomes an alert, waits out its grace window, suppresses under
 * its machine, escalates to a person, gets acknowledged, and finally resolves —
 * driven only by `runSweep`, exactly as the dispatcher drives it.
 *
 * Only the CHECKS are faked. Everything between the check result and the
 * message is the production path.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { DbClient } from '../../src/db/client';
import {
  type Alert,
  type Monitor,
  type Route,
  alerts,
  modules,
  monitors,
} from '../../src/db/schema';
import { acknowledgeAlert } from '../../src/services/alerting/ack';
import { moduleCheckAlertKey } from '../../src/services/alerting/keys';
import type { NotifyDeps } from '../../src/services/alerting/notifier';
import { buildNotifyDeps } from '../../src/services/alerting/notify-deps';
import {
  addPolicyStep,
  createPerson,
  createPolicy,
  createRoute,
} from '../../src/services/alerting/people';
import { machineAlertKey } from '../../src/services/alerting/suppression';
import { type SweepDeps, runSweep } from '../../src/services/alerting/sweep-runner';
import type { DriftFinding } from '../../src/services/audit/types';
import type { HealthCheckResult } from '../../src/services/health-runner';
import { setupTestDatabase } from '../../src/test-utils/setup-test-db';

const GRACE_MS = 10 * 60_000;
const MODULE = 'caddy';
const CHECK = 'cert-validity';
const KEY = moduleCheckAlertKey(MODULE, CHECK);

describe('alerting lifecycle', () => {
  let dir: string;
  let db: DbClient;
  let route: Route;
  let personId: string;
  let policyId: string;

  /** Test-controlled clock — the sweep is entirely time-driven. */
  let now: Date;
  const advance = (minutes: number) => {
    now = new Date(now.getTime() + minutes * 60_000);
  };

  /** What the faked module check currently reports. */
  let moduleHealth: HealthCheckResult;
  let machineFindings: DriftFinding[];

  const sent: { address: string; body: string }[] = [];

  function sweepDeps(): SweepDeps {
    return {
      monitorDeps: {
        runModuleCheck: async () => moduleHealth,
        runBuiltinCheck: async () => machineFindings,
        loadModuleCoverage: () => [],
        now: () => now,
        graceMs: GRACE_MS,
      },
      // No topology in these tests: suppression by machine edge has its own
      // unit coverage, and wiring a fake one here would test the fake.
      loadTopology: () => ({ moduleSystems: [], zoneProviders: [] }),
      loadDeployWindowModules: () => new Set(),
      loadPausedModules: () => new Set(),
      isSuppressible: () => true,
      notifyDepsFor: (alert): NotifyDeps => ({
        steps: [{ stepIndex: 0, routeId: route.id, delayMinutes: 0 }],
        routes: new Map([[route.id, { id: route.id, severityFloor: 'warning', enabled: true }]]),
        routeDetails: new Map([[route.id, route]]),
        quietHoursByPerson: new Map(),
        bypassQuietHours: true,
        transportFor: () => ({
          send: async (request: { address: string; body: string }) => {
            sent.push(request);
            return { messageId: `m-${sent.length}` };
          },
        }),
        mintToken: () => `T${alert.id.slice(0, 5)}`,
        now,
      }),
      now: () => now,
    };
  }

  const allMonitors = (): Monitor[] => db.select().from(monitors).all();
  const liveAlert = (): Alert | undefined =>
    db.select().from(alerts).where(eq(alerts.key, KEY)).all().at(-1);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'alerting-lifecycle-'));
    const dbPath = join(dir, 'celilo.db');
    process.env.CELILO_DB_PATH = dbPath;
    db = await setupTestDatabase(dbPath);

    now = new Date('2026-07-28T12:00:00Z');
    sent.length = 0;
    moduleHealth = { moduleId: MODULE, status: 'healthy', checks: [] };
    machineFindings = [];

    db.insert(modules)
      .values({
        id: 'signal',
        name: 'Signal',
        version: '0.1.0',
        manifestData: {},
        sourcePath: '/tmp/signal',
      })
      .run();
    // The monitored module itself: a `module_hook` monitor's cadence resolves
    // from the module's manifest and config now, so the row has to exist.
    db.insert(modules)
      .values({
        id: MODULE,
        name: MODULE,
        version: '1.0.0',
        state: 'INSTALLED',
        // 5m matches the monitor rows below — the cadence the sweep uses for a
        // module now comes from HERE, not from the row.
        manifestData: { id: MODULE, hooks: { health_check: { script: './h.ts', interval: '5m' } } },
        sourcePath: `/tmp/${MODULE}`,
      })
      .run();

    const person = createPerson(db, { name: 'peter', timezone: 'UTC' });
    personId = person.id;
    route = createRoute(db, {
      personId: person.id,
      transportModuleId: 'signal',
      address: '+15550001',
      canAck: true,
    });
    policyId = createPolicy(db, 'default').id;

    db.insert(monitors)
      .values({
        id: 'mon-caddy',
        kind: 'module_hook' as const,
        target: MODULE,
        intervalMinutes: 5,
        severity: 'critical',
        escalationPolicyId: policyId,
      })
      .run();
  });

  afterEach(() => {
    db.$client.close();
    process.env.CELILO_DB_PATH = undefined;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  /**
   * The same sweep, but resolving the escalation policy through the PRODUCTION
   * path — `buildNotifyDeps`, reading the monitor's policy out of the database.
   * Only the wire is faked, and only because a transport needs a deployed
   * module.
   *
   * Every other test here hands `runSweep` a hand-built NotifyDeps, which is
   * exactly how the snapshot bug survived: no test ever exercised the code that
   * decides which policy an alert belongs to.
   */
  function realPolicySweepDeps(): SweepDeps {
    const base = sweepDeps();
    return {
      ...base,
      notifyDepsFor: (alert) => {
        const real = buildNotifyDeps(db, alert, now);
        if (!real) return null;
        return {
          ...real,
          transportFor: () => ({
            send: async (request: { address: string; body: string }) => {
              sent.push(request);
              return { messageId: `m-${sent.length}` };
            },
          }),
          now,
        };
      },
    };
  }

  /**
   * The bug this suite exists to prevent (#481).
   *
   * An operator only reaches for `escalation-policy assign` once something is
   * already firing and reaching nobody. The policy used to be copied onto the
   * alert row at creation, so assigning one afterwards changed nothing for the
   * alert being fixed — `assign` reported success, the very next sweep still
   * reported the alert unrouted, and a real check went 20 hours without paging
   * anyone.
   */
  test('a policy assigned while an alert is already firing pages on the next sweep', async () => {
    // The state every monitor is in before anyone has configured alerting.
    db.update(monitors).set({ escalationPolicyId: null }).where(eq(monitors.id, 'mon-caddy')).run();
    addPolicyStep(db, policyId, route.id, 0);

    moduleHealth = {
      moduleId: MODULE,
      status: 'unhealthy',
      checks: [{ name: CHECK, status: 'fail', message: 'expires in 2 days' }],
    };
    await runSweep(db, allMonitors(), realPolicySweepDeps());
    advance(11);
    const unrouted = await runSweep(db, allMonitors(), realPolicySweepDeps());

    // Firing, past grace, and reaching nobody — and the sweep says WHICH alert
    // and which monitor to aim the remedy at.
    expect(liveAlert()?.state).toBe('firing');
    expect(unrouted.noPolicy).toEqual([{ alertKey: KEY, monitor: MODULE }]);
    expect(sent).toHaveLength(0);

    // The operator does exactly what that message tells them to. This is the
    // single write `celilo escalation-policy assign <policy> <monitor>` makes.
    db.update(monitors)
      .set({ escalationPolicyId: policyId })
      .where(eq(monitors.id, 'mon-caddy'))
      .run();

    advance(6);
    const report = await runSweep(db, allMonitors(), realPolicySweepDeps());

    expect(report.noPolicy).toEqual([]);
    expect(report.notified).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toContain(KEY);
  });

  test('a healthy check creates no alert at all', async () => {
    const report = await runSweep(db, allMonitors(), sweepDeps());

    expect(report.monitorsRun).toBe(1);
    expect(liveAlert()).toBeUndefined();
    expect(sent).toHaveLength(0);
  });

  test('failing → grace → firing → paged → acked → resolved', async () => {
    moduleHealth = {
      moduleId: MODULE,
      status: 'unhealthy',
      checks: [{ name: CHECK, status: 'fail', message: 'expires in 2 days' }],
    };

    // 1. First failing run. The alert exists but nobody is told (S1) — a check
    //    that clears within its grace window must never page.
    await runSweep(db, allMonitors(), sweepDeps());
    expect(liveAlert()?.state).toBe('pending');
    expect(sent).toHaveLength(0);

    // 2. Still failing after the grace window. Now it fires, and pages.
    advance(11);
    const report = await runSweep(db, allMonitors(), sweepDeps());
    expect(liveAlert()?.state).toBe('firing');
    expect(report.promoted).toBe(1);
    expect(report.notified).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toContain(KEY);

    // 3. The step was taken, so the next sweep does not re-page the same person.
    advance(6);
    const second = await runSweep(db, allMonitors(), sweepDeps());
    expect(second.notified).toBe(0);
    expect(sent).toHaveLength(1);

    // 4. Ack stops escalation but leaves the alert FIRING — the problem is
    //    still happening, someone is just handling it (S5).
    const alertId = liveAlert()?.id as string;
    acknowledgeAlert(db, alertId, personId, now);
    expect(liveAlert()?.state).toBe('acked');

    // 5. The check passes. Resolution is by set difference: the key is absent
    //    from a SUCCESSFUL run, so the alert resolves without anyone saying so.
    moduleHealth = { moduleId: MODULE, status: 'healthy', checks: [] };
    advance(6);
    await runSweep(db, allMonitors(), sweepDeps());

    const resolved = db.select().from(alerts).where(eq(alerts.id, alertId)).get();
    expect(resolved?.state).toBe('resolved');
    // activeKey released, so the same key may fire again later.
    expect(resolved?.activeKey).toBeNull();
  });

  test('a key that fires again after resolving gets a new row, keeping history', async () => {
    moduleHealth = {
      moduleId: MODULE,
      status: 'unhealthy',
      checks: [{ name: CHECK, status: 'fail', message: 'expires in 2 days' }],
    };
    await runSweep(db, allMonitors(), sweepDeps());

    moduleHealth = { moduleId: MODULE, status: 'healthy', checks: [] };
    advance(6);
    await runSweep(db, allMonitors(), sweepDeps());

    moduleHealth = {
      moduleId: MODULE,
      status: 'unhealthy',
      checks: [{ name: CHECK, status: 'fail', message: 'expired' }],
    };
    advance(6);
    await runSweep(db, allMonitors(), sweepDeps());

    const rows = db.select().from(alerts).where(eq(alerts.key, KEY)).all();
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.activeKey !== null)).toHaveLength(1);
  });

  test('a silenced alert stops paging and the silence expires on its own', async () => {
    moduleHealth = {
      moduleId: MODULE,
      status: 'unhealthy',
      checks: [{ name: CHECK, status: 'fail', message: 'expires in 2 days' }],
    };
    await runSweep(db, allMonitors(), sweepDeps());
    advance(11);
    await runSweep(db, allMonitors(), sweepDeps());
    expect(sent).toHaveLength(1);

    const alertId = liveAlert()?.id as string;
    db.update(alerts)
      .set({ silencedUntil: new Date(now.getTime() + 30 * 60_000), escalationStep: 0 })
      .where(eq(alerts.id, alertId))
      .run();

    advance(6);
    expect((await runSweep(db, allMonitors(), sweepDeps())).notified).toBe(0);

    // Silence is deliberate and EXPIRING — that is what makes it safe to offer.
    advance(31);
    expect((await runSweep(db, allMonitors(), sweepDeps())).notified).toBe(1);
  });

  test('a warning never pages a route whose floor is critical', async () => {
    db.update(monitors).set({ severity: 'warning' }).where(eq(monitors.id, 'mon-caddy')).run();
    db.insert(monitors)
      .values({
        id: 'mon-unused',
        kind: 'module_hook' as const,
        target: 'nothing',
        intervalMinutes: 5,
        severity: 'warning',
        enabled: false,
      })
      .run();

    moduleHealth = {
      moduleId: MODULE,
      status: 'unhealthy',
      checks: [{ name: CHECK, status: 'fail', message: 'slow' }],
    };
    await runSweep(db, allMonitors(), sweepDeps());
    advance(11);

    const deps = sweepDeps();
    const criticalOnly: SweepDeps = {
      ...deps,
      notifyDepsFor: (alert) => {
        const base = deps.notifyDepsFor(alert);
        if (!base) return null;
        return {
          ...base,
          routes: new Map([[route.id, { id: route.id, severityFloor: 'critical', enabled: true }]]),
        };
      },
    };

    const report = await runSweep(db, allMonitors(), criticalOnly);
    expect(report.notified).toBe(0);
    expect(liveAlert()?.state).toBe('firing');
    expect(sent).toHaveLength(0);
  });

  test('an unreachable machine and a module failure are separate alerts', async () => {
    db.insert(monitors)
      .values({
        id: 'mon-machines',
        kind: 'builtin_check' as const,
        target: 'machines_reachable',
        intervalMinutes: 5,
        severity: 'critical',
        suppressible: false,
        escalationPolicyId: policyId,
      })
      .run();

    moduleHealth = {
      moduleId: MODULE,
      status: 'unhealthy',
      checks: [{ name: CHECK, status: 'fail', message: 'unreachable' }],
    };
    machineFindings = [
      {
        category: 'machines_reachable',
        // `blocked` is the audit vocabulary for "cannot proceed" — the
        // monitor's own severity is what makes the resulting alert critical.
        severity: 'blocked',
        code: 'machine_unreachable',
        subject: 'web-01',
        message: 'ssh timed out',
      },
    ];

    await runSweep(db, allMonitors(), sweepDeps());
    const keys = db
      .select({ key: alerts.key })
      .from(alerts)
      .all()
      .map((r) => r.key);

    expect(keys).toContain(KEY);
    expect(keys).toContain(machineAlertKey('web-01'));
  });
});
