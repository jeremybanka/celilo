import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineEvents, openBus } from '@celilo/event-bus';
import {
  emitDeployCompleted,
  emitDeployFailed,
  emitDeployStarted,
  emitHealthCheckFailed,
  emitSystemCreated,
  emitSystemDestroyed,
  emitUninstallCompleted,
  emitUninstallFailed,
  emitUninstallStarted,
} from './celilo-events';

describe('celilo lifecycle events', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'celilo-events-test-'));
    dbPath = join(dir, 'events.db');
    process.env.EVENT_BUS_DB = dbPath;
  });
  afterEach(() => {
    process.env.EVENT_BUS_DB = undefined;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  function recentEvents() {
    const bus = openBus({ dbPath, events: defineEvents({}) });
    try {
      return bus.recentEvents({ limit: 100 });
    } finally {
      bus.close();
    }
  }

  it('emits deploy.started.<module> with expected payload', () => {
    emitDeployStarted({ module: 'lunacycle', startedAt: 1234 });
    const events = recentEvents();
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('deploy.started.lunacycle');
    expect(events[0].payload).toEqual({ module: 'lunacycle', startedAt: 1234 });
  });

  it('emits deploy.completed.<module> with duration', () => {
    emitDeployCompleted({ module: 'authentik', startedAt: 1000, durationMs: 5500 });
    const events = recentEvents();
    expect(events[0].type).toBe('deploy.completed.authentik');
    expect((events[0].payload as { durationMs: number }).durationMs).toBe(5500);
  });

  it('emits deploy.failed.<module> with error', () => {
    emitDeployFailed({
      module: 'authentik',
      startedAt: 1000,
      durationMs: 200,
      error: 'oops',
    });
    const events = recentEvents();
    expect(events[0].type).toBe('deploy.failed.authentik');
    expect((events[0].payload as { error: string }).error).toBe('oops');
  });

  it('emits health-check.failed.<module>', () => {
    emitHealthCheckFailed({ module: 'lunacycle', reason: 'http 503' });
    const events = recentEvents();
    expect(events[0].type).toBe('health-check.failed.lunacycle');
  });

  it('emits uninstall.started.<module>', () => {
    emitUninstallStarted({ module: 'caddy', startedAt: 2000 });
    const events = recentEvents();
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('uninstall.started.caddy');
    expect(events[0].payload).toEqual({ module: 'caddy', startedAt: 2000 });
  });

  it('emits uninstall.completed.<module> with duration', () => {
    emitUninstallCompleted({ module: 'caddy', startedAt: 2000, durationMs: 1500 });
    const events = recentEvents();
    expect(events[0].type).toBe('uninstall.completed.caddy');
    expect((events[0].payload as { durationMs: number }).durationMs).toBe(1500);
  });

  it('emits uninstall.failed.<module> with error', () => {
    emitUninstallFailed({
      module: 'caddy',
      startedAt: 2000,
      durationMs: 300,
      error: 'terraform destroy failed',
    });
    const events = recentEvents();
    expect(events[0].type).toBe('uninstall.failed.caddy');
    expect((events[0].payload as { error: string }).error).toBe('terraform destroy failed');
  });

  it('emits system.created.<module> with host identity', () => {
    emitSystemCreated({ module: 'technitium', hostname: 'dns-int', targetIp: '192.168.0.53' });
    const events = recentEvents();
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('system.created.technitium');
    expect(events[0].payload).toEqual({
      module: 'technitium',
      hostname: 'dns-int',
      targetIp: '192.168.0.53',
    });
  });

  it('emits system.destroyed.<module> with host identity', () => {
    emitSystemDestroyed({ module: 'caddy', hostname: 'www', targetIp: '10.0.10.10' });
    const events = recentEvents();
    expect(events[0].type).toBe('system.destroyed.caddy');
    expect((events[0].payload as { hostname: string }).hostname).toBe('www');
  });

  it('system.created.* subscriber receives a delivery (the D5 fan-out path)', () => {
    const setupBus = openBus({ dbPath, events: defineEvents({}) });
    setupBus.subscribe({
      name: 'dns-internal.auto-register',
      pattern: 'system.created.*',
      handler: 'unused',
    });
    setupBus.close();

    emitSystemCreated({ module: 'lunacycle', hostname: 'lunacycle', targetIp: '10.0.20.11' });

    const bus = openBus({ dbPath, events: defineEvents({}) });
    try {
      expect(bus.pendingDeliveries()).toHaveLength(1);
    } finally {
      bus.close();
    }
  });

  it('triggers persistent subscribers and creates deliveries', () => {
    // Pre-register a subscriber that targets all completed deploys.
    const setupBus = openBus({ dbPath, events: defineEvents({}) });
    setupBus.subscribe({
      name: 'test-watcher',
      pattern: 'deploy.completed.*',
      handler: 'unused',
    });
    setupBus.close();

    emitDeployCompleted({ module: 'lunacycle', startedAt: 1, durationMs: 2 });

    const bus = openBus({ dbPath, events: defineEvents({}) });
    try {
      const pending = bus.pendingDeliveries();
      expect(pending).toHaveLength(1);
    } finally {
      bus.close();
    }
  });

  it('does not throw when the bus path is unwritable', () => {
    process.env.EVENT_BUS_DB = '/proc/no/such/place/events.db';
    expect(() => emitDeployStarted({ module: 'x', startedAt: 0 })).not.toThrow();
  });
});
