/**
 * Monitor CRUD.
 *
 * A monitor binds a thing to check to a cadence, a severity, and an escalation
 * policy. Operators address them by their target (`caddy`,
 * `machines_reachable`) rather than by id — per CLAUDE.md, a UUID never
 * reaches the operator.
 */

import { randomUUID } from 'node:crypto';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { DbClient } from '../../db/client';
import {
  type AlertSeverity,
  type Monitor,
  type MonitorKind,
  alerts,
  monitors,
} from '../../db/schema';
import { ALERTING_SWEEP_PATTERN, parseIntervalMinutes } from '../cadence';

/** The `module_configs` key an operator's health-check cadence is stored under. */
export const HEALTH_CHECK_INTERVAL_CONFIG_KEY = 'health_check_interval';

export interface CreateMonitorInput {
  kind: MonitorKind;
  target: string;
  intervalMinutes: number;
  severity?: AlertSeverity;
  suppressible?: boolean;
  escalationPolicyId?: string | null;
}

export function listMonitors(db: DbClient): Monitor[] {
  return db.select().from(monitors).all();
}

export function findMonitor(db: DbClient, kind: MonitorKind, target: string): Monitor | undefined {
  return db
    .select()
    .from(monitors)
    .where(and(eq(monitors.kind, kind), eq(monitors.target, target)))
    .get();
}

/**
 * Find a monitor by target alone.
 *
 * Targets are unique in practice — a module id and an audit category cannot
 * collide, since audit categories are a fixed snake_case set and module ids are
 * kebab-case. Resolving by target alone is what lets the operator type
 * `celilo monitor run caddy` without also naming the kind.
 */
export function findMonitorByTarget(db: DbClient, target: string): Monitor | undefined {
  return db.select().from(monitors).where(eq(monitors.target, target)).get();
}

export function createMonitor(db: DbClient, input: CreateMonitorInput): Monitor {
  const id = randomUUID();
  db.insert(monitors)
    .values({
      id,
      kind: input.kind,
      target: input.target,
      intervalMinutes: input.intervalMinutes,
      severity: input.severity ?? 'critical',
      suppressible: input.suppressible ?? true,
      escalationPolicyId: input.escalationPolicyId ?? null,
    })
    .run();
  return db.select().from(monitors).where(eq(monitors.id, id)).get() as Monitor;
}

/**
 * Ensure a monitor exists for a module that declares a suggested interval.
 *
 * Called on deploy. Never overwrites an existing monitor: the manifest's
 * interval is the author's SUGGESTION and the operator's setting must survive
 * module upgrades, so a second call is a no-op rather than a reset.
 *
 * Returns the monitor when one was created, null when one already existed or
 * the manifest declares no interval.
 */
export function ensureMonitorForModule(
  db: DbClient,
  moduleId: string,
  suggestedInterval: string | undefined,
): Monitor | null {
  if (!suggestedInterval) return null;
  if (findMonitor(db, 'module_hook', moduleId)) return null;

  const intervalMinutes = parseIntervalMinutes(suggestedInterval);
  if (intervalMinutes === null) return null;

  return createMonitor(db, { kind: 'module_hook', target: moduleId, intervalMinutes });
}

/**
 * Enable or disable a monitor.
 *
 * Disabling resolves its alerts rather than leaving them hanging: a disabled
 * monitor will never report on them again, so anything still live would be
 * frozen forever with no way to clear.
 */
export function setMonitorEnabled(
  db: DbClient,
  monitorId: string,
  enabled: boolean,
  now: Date,
): void {
  db.update(monitors).set({ enabled }).where(eq(monitors.id, monitorId)).run();
  if (!enabled) resolveMonitorAlerts(db, monitorId, now);
}

/** Resolve every live alert owned by a monitor. */
export function resolveMonitorAlerts(db: DbClient, monitorId: string, now: Date): number {
  const live = db
    .select({ id: alerts.id })
    .from(alerts)
    .where(and(eq(alerts.monitorId, monitorId), isNotNull(alerts.activeKey)))
    .all();

  for (const row of live) {
    db.update(alerts)
      .set({ state: 'resolved', activeKey: null, resolvedAt: now })
      .where(eq(alerts.id, row.id))
      .run();
  }
  return live.length;
}

/**
 * The bus subscriber that makes alerting run by itself.
 *
 * Registered as an ordinary subscriber with a shell handler, exactly like a
 * module subscription — the dispatcher spawns `celilo alerts sweep` on every
 * five-minute tick. No new scheduling mechanism: `timer.tick.5m` already
 * exists, already survives restarts, and already has retry and dedup.
 *
 * Idempotent: `bus.subscribe` upserts by name, so calling this on every
 * monitor creation is safe and means switching on the first monitor is also
 * what switches on the sweep.
 */
export const ALERTING_SWEEP_SUBSCRIBER = 'celilo-alerting-sweep';
// The tick itself lives in services/cadence.ts, next to the floor derived from
// it — a sweep whose tick and whose finest servable cadence are stated in two
// files is the pair that drifts.
export { ALERTING_SWEEP_PATTERN };

export interface SubscriberRegistrar {
  subscribe(options: {
    name: string;
    pattern: string;
    handler: string;
    registeredBy?: string;
  }): unknown;
}

export const ALERTING_POLL_SUBSCRIBER = 'celilo-alerting-inbound';

export function ensureSweepSubscriber(bus: SubscriberRegistrar): void {
  bus.subscribe({
    name: ALERTING_SWEEP_SUBSCRIBER,
    pattern: ALERTING_SWEEP_PATTERN,
    handler: 'celilo alerts sweep',
    registeredBy: 'celilo-alerting',
  });
}

/**
 * Read inbound replies on the same five-minute tick.
 *
 * Five minutes is coarse for an ack — the design wants seconds — but the bus
 * timer menu is deliberately fixed, and a coarse ack that works beats a
 * bespoke scheduler that has to be supervised. An operator wanting faster
 * turnaround runs `celilo alerts poll`, and a tighter loop can be added later
 * without changing anything else.
 */
export function ensureInboundSubscriber(bus: SubscriberRegistrar): void {
  bus.subscribe({
    name: ALERTING_POLL_SUBSCRIBER,
    pattern: ALERTING_SWEEP_PATTERN,
    handler: 'celilo alerts poll',
    registeredBy: 'celilo-alerting',
  });
}

export function deleteMonitor(db: DbClient, monitorId: string, now: Date): void {
  resolveMonitorAlerts(db, monitorId, now);
  db.delete(monitors).where(eq(monitors.id, monitorId)).run();
}
