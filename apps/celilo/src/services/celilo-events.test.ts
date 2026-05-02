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
} from './celilo-events';

describe('celilo lifecycle events', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'celilo-events-test-'));
    dbPath = join(dir, 'events.db');
    process.env.CELILO_EVENT_BUS_PATH = dbPath;
  });
  afterEach(() => {
    process.env.CELILO_EVENT_BUS_PATH = undefined;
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
    process.env.CELILO_EVENT_BUS_PATH = '/proc/no/such/place/events.db';
    expect(() => emitDeployStarted({ module: 'x', startedAt: 0 })).not.toThrow();
  });
});
