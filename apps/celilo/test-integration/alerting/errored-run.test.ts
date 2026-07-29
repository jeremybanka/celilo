/**
 * The errored-run guard, end to end.
 *
 * The single most dangerous failure an alerting system can have is the false
 * all-clear: a check that could not RUN being read as a check that found
 * nothing wrong. Every alert it was watching would resolve, and the operator
 * would be told everything is fine at the exact moment they can see least.
 *
 * So a run whose outcome is `error` resolves NOTHING. It freezes every item
 * alert it owns and raises one module-level alert saying the check itself is
 * broken — which is the true statement, and the only one available.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { DbClient } from '../../src/db/client';
import { type Alert, type Monitor, alerts, monitorRuns, monitors } from '../../src/db/schema';
import { moduleAlertKey, moduleCheckAlertKey } from '../../src/services/alerting/keys';
import { type MonitorRunDeps, runOneMonitor } from '../../src/services/alerting/run-monitor';
import type { HealthCheckResult } from '../../src/services/health-runner';
import { setupTestDatabase } from '../../src/test-utils/setup-test-db';

const GRACE_MS = 10 * 60_000;
const MODULE = 'caddy';
const CERT = moduleCheckAlertKey(MODULE, 'cert-validity');
const DISK = moduleCheckAlertKey(MODULE, 'disk-space');
const MODULE_KEY = moduleAlertKey(MODULE);

describe('an errored monitor run', () => {
  let dir: string;
  let db: DbClient;
  let now: Date;
  let health: HealthCheckResult;

  const advance = (minutes: number) => {
    now = new Date(now.getTime() + minutes * 60_000);
  };

  const deps = (): MonitorRunDeps => ({
    runModuleCheck: async () => health,
    runBuiltinCheck: async () => [],
    loadModuleCoverage: () => [],
    now: () => now,
    graceMs: GRACE_MS,
  });

  const monitor = (): Monitor =>
    db.select().from(monitors).where(eq(monitors.id, 'mon-caddy')).get() as Monitor;

  const byKey = (key: string): Alert | undefined =>
    db.select().from(alerts).where(eq(alerts.key, key)).all().at(-1);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'alerting-errored-'));
    const dbPath = join(dir, 'celilo.db');
    process.env.CELILO_DB_PATH = dbPath;
    db = await setupTestDatabase(dbPath);

    now = new Date('2026-07-28T12:00:00Z');
    health = { moduleId: MODULE, status: 'healthy', checks: [] };

    db.insert(monitors)
      .values({
        id: 'mon-caddy',
        kind: 'module_hook' as const,
        target: MODULE,
        intervalMinutes: 5,
        severity: 'critical',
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

  /** Get two item alerts live, one of which we will watch across the error. */
  async function establishFailing(): Promise<void> {
    health = {
      moduleId: MODULE,
      status: 'unhealthy',
      checks: [
        { name: 'cert-validity', status: 'fail', message: 'expires in 2 days' },
        { name: 'disk-space', status: 'fail', message: '/var 94% used' },
      ],
    };
    await runOneMonitor(db, monitor(), deps());
  }

  test('item alerts survive an errored run instead of resolving', async () => {
    await establishFailing();
    expect(byKey(CERT)?.state).not.toBe('resolved');
    expect(byKey(DISK)?.state).not.toBe('resolved');

    advance(6);
    health = {
      moduleId: MODULE,
      status: 'error',
      checks: [],
      error: 'ssh: connect to host caddy port 22: timed out',
    };
    const summary = await runOneMonitor(db, monitor(), deps());

    expect(summary.outcome).toBe('error');
    // Nothing resolved. This is the whole guard.
    expect(summary.resolvedIds).toHaveLength(0);
    expect(byKey(CERT)?.state).not.toBe('resolved');
    expect(byKey(DISK)?.state).not.toBe('resolved');
    expect(byKey(CERT)?.activeKey).toBe(CERT);
  });

  test('an errored run raises a module-level alert about the check itself', async () => {
    advance(6);
    health = { moduleId: MODULE, status: 'error', checks: [], error: 'hook exited 127' };
    await runOneMonitor(db, monitor(), deps());

    const moduleAlert = byKey(MODULE_KEY);
    expect(moduleAlert).toBeDefined();
    expect(moduleAlert?.message).toContain('127');
    // No item alerts were invented — the run learned nothing about them.
    expect(byKey(CERT)).toBeUndefined();
    expect(byKey(DISK)).toBeUndefined();
  });

  test('the error is recorded on the run so the history shows WHY', async () => {
    advance(6);
    health = { moduleId: MODULE, status: 'error', checks: [], error: 'ssh timed out' };
    await runOneMonitor(db, monitor(), deps());

    const run = db.select().from(monitorRuns).all().at(-1);
    expect(run?.outcome).toBe('error');
    expect(run?.errorMessage).toContain('ssh timed out');
  });

  /**
   * The recovery half. A SUCCESSFUL run is authoritative again, so the set
   * difference applies as normal: whatever it does not report is genuinely
   * fixed, and the module-level alert clears with it.
   */
  test('a successful run after the error resolves correctly by set difference', async () => {
    await establishFailing();

    advance(6);
    health = { moduleId: MODULE, status: 'error', checks: [], error: 'ssh timed out' };
    await runOneMonitor(db, monitor(), deps());
    expect(byKey(MODULE_KEY)?.state).not.toBe('resolved');

    // The box comes back, and only one of the two problems is still real.
    advance(6);
    health = {
      moduleId: MODULE,
      status: 'unhealthy',
      checks: [
        { name: 'cert-validity', status: 'fail', message: 'expires in 2 days' },
        { name: 'disk-space', status: 'pass', message: '/var 41% used' },
      ],
    };
    await runOneMonitor(db, monitor(), deps());

    // Absent from a successful run => resolved.
    expect(byKey(DISK)?.state).toBe('resolved');
    expect(byKey(DISK)?.activeKey).toBeNull();
    // Still reported => still live.
    expect(byKey(CERT)?.state).not.toBe('resolved');
    // The check runs again, so the module-level alert is over.
    expect(byKey(MODULE_KEY)?.state).toBe('resolved');
  });

  test('a repeated error does not stack duplicate module-level alerts', async () => {
    health = { moduleId: MODULE, status: 'error', checks: [], error: 'ssh timed out' };
    await runOneMonitor(db, monitor(), deps());
    advance(6);
    await runOneMonitor(db, monitor(), deps());
    advance(6);
    await runOneMonitor(db, monitor(), deps());

    const live = db
      .select()
      .from(alerts)
      .where(eq(alerts.key, MODULE_KEY))
      .all()
      .filter((a) => a.activeKey !== null);
    expect(live).toHaveLength(1);
  });
});
