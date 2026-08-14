/**
 * `celilo monitor` after cadence moved to per-module policy.
 *
 * Two properties, both operator-facing. A built-in check can be re-cadenced
 * without losing its alert history — it has no module and no manifest, so its
 * row legitimately is the config. A module target is refused by the fleet-level
 * commands and told where its cadence actually lives; without that refusal
 * there would be two ways to set one module's cadence and they would disagree
 * about what `module status` shows.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { handleMonitor } from '../../src/cli/commands/monitor';
import type { DbClient } from '../../src/db/client';
import { alerts, modules, monitors } from '../../src/db/schema';
import { setupTestDatabase } from '../../src/test-utils/setup-test-db';

describe('monitor commands', () => {
  let dir: string;
  let db: DbClient;
  let previousEventBusDb: string | undefined;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'monitor-commands-'));
    process.env.CELILO_DB_PATH = join(dir, 'celilo.db');
    // `monitor add` arms the alerting sweep subscriber, which opens the event
    // bus at `getEventBusPath()`. Without this the test writes to the REAL bus
    // — the operator's own `events.db` on a workstation, and an unwritable
    // path in CI.
    previousEventBusDb = process.env.EVENT_BUS_DB;
    process.env.EVENT_BUS_DB = join(dir, 'events.db');
    db = await setupTestDatabase(process.env.CELILO_DB_PATH);

    db.insert(modules)
      .values({
        id: 'caddy',
        name: 'caddy',
        version: '1.0.0',
        state: 'INSTALLED',
        sourcePath: dir,
        manifestData: {
          id: 'caddy',
          hooks: { health_check: { script: './h.ts', interval: '15m' } },
        },
      })
      .run();
    db.insert(monitors)
      .values({ id: 'mon-module', kind: 'module_hook', target: 'caddy', intervalMinutes: 15 })
      .run();
    db.insert(monitors)
      .values({ id: 'mon-builtin', kind: 'builtin_check', target: 'backups', intervalMinutes: 60 })
      .run();
  });

  afterEach(() => {
    db.$client.close();
    process.env.CELILO_DB_PATH = undefined;
    if (previousEventBusDb === undefined) {
      Reflect.deleteProperty(process.env, 'EVENT_BUS_DB');
    } else {
      process.env.EVENT_BUS_DB = previousEventBusDb;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  test('set-interval re-cadences a built-in check and keeps its alert history', async () => {
    db.insert(alerts)
      .values({
        id: 'alert-1',
        monitorId: 'mon-builtin',
        key: 'builtin:backups/module:forgejo',
        activeKey: 'builtin:backups/module:forgejo',
        severity: 'warning',
        state: 'firing',
        message: 'stale',
        graceUntil: new Date('2026-08-13T00:00:00Z'),
      })
      .run();

    const result = await handleMonitor('set-interval', ['backups', '6h']);
    expect(result.success).toBe(true);

    expect(
      db.select().from(monitors).where(eq(monitors.id, 'mon-builtin')).get()?.intervalMinutes,
    ).toBe(360);
    // Re-creating the monitor would have orphaned this.
    expect(db.select().from(alerts).where(eq(alerts.id, 'alert-1')).get()?.state).toBe('firing');
  });

  test('set-interval refuses a cadence the sweep cannot serve', async () => {
    const result = await handleMonitor('set-interval', ['backups', '1m']);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('5m');
  });

  test('set-interval refuses a module target and names the per-module command', async () => {
    const result = await handleMonitor('set-interval', ['caddy', '1h']);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('module config set caddy health_check_interval');
    }
    expect(
      db.select().from(monitors).where(eq(monitors.id, 'mon-module')).get()?.intervalMinutes,
    ).toBe(15);
  });

  test.each(['enable', 'disable'] as const)(
    '%s refuses a module target and names the per-module command',
    async (verb) => {
      const result = await handleMonitor(verb, ['caddy']);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain('module config set caddy health_check_interval');
      }
    },
  );

  // `monitor add` still creates the row for a module nothing has deployed —
  // that is the only way `monitor run <module>` can work for a transport
  // celilo never installed. Only the cadence flag is refused.
  test('add creates a row for an undeployed module, but refuses --interval', async () => {
    const withFlag = await handleMonitor('add', ['signal'], { interval: '15m' });
    expect(withFlag.success).toBe(false);
    if (!withFlag.success) {
      expect(withFlag.error).toContain('module config set signal health_check_interval');
    }

    const created = await handleMonitor('add', ['signal']);
    expect(created.success).toBe(true);
    expect(db.select().from(monitors).where(eq(monitors.target, 'signal')).get()?.kind).toBe(
      'module_hook',
    );
  });

  test('add on a module that already has a row says where the cadence lives', async () => {
    const result = await handleMonitor('add', ['caddy']);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('already exists');
      expect(result.error).toContain('module config set caddy health_check_interval');
    }
  });

  test('disable still works on a built-in check', async () => {
    const result = await handleMonitor('disable', ['backups']);
    expect(result.success).toBe(true);
    expect(db.select().from(monitors).where(eq(monitors.id, 'mon-builtin')).get()?.enabled).toBe(
      false,
    );
  });
});
