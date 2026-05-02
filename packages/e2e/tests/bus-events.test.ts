import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineEvents, openBus } from '@celilo/event-bus';
import {
  emitRunCompleted,
  emitRunFailed,
  emitRunStarted,
  emitTestCompleted,
  emitTestStarted,
  resolveBusPath,
} from '../src/bus-events';

describe('cele2e bus-events', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cele2e-bus-test-'));
    dbPath = join(dir, 'events.db');
    process.env.CELILO_EVENT_BUS_PATH = dbPath;
  });
  afterEach(() => {
    delete process.env.CELILO_EVENT_BUS_PATH;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  function recent() {
    const bus = openBus({ dbPath, events: defineEvents({}) });
    try {
      return bus.recentEvents({ limit: 100 });
    } finally {
      bus.close();
    }
  }

  it('emits e2e.run.started.<runId>', () => {
    emitRunStarted({
      runId: 'abc123',
      scenario: 'multi-test',
      testNames: ['deploy', 'auth'],
      moduleDirs: ['/m/lunacycle'],
      startedAt: 1000,
    });
    const events = recent();
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('e2e.run.started.abc123');
    expect((events[0].payload as { testNames: string[] }).testNames).toEqual([
      'deploy',
      'auth',
    ]);
  });

  it('emits e2e.run.completed.<runId> with summary', () => {
    emitRunCompleted({
      runId: 'r1',
      total: 3,
      passed: 2,
      failed: 1,
      durationMs: 60_000,
      resultsDir: '/r/2026-05-01',
    });
    const events = recent();
    expect(events[0].type).toBe('e2e.run.completed.r1');
    const p = events[0].payload as { passed: number; failed: number };
    expect(p.passed).toBe(2);
    expect(p.failed).toBe(1);
  });

  it('emits e2e.run.failed.<runId> on errors', () => {
    emitRunFailed({ runId: 'r1', durationMs: 100, error: 'Docker is unavailable' });
    const events = recent();
    expect(events[0].type).toBe('e2e.run.failed.r1');
    expect((events[0].payload as { error: string }).error).toBe('Docker is unavailable');
  });

  it('emits e2e.test.started.<runId> and e2e.test.completed.<runId>', () => {
    emitTestStarted({ runId: 'r1', name: 'deploy', expectedDurationS: 300 });
    emitTestCompleted({
      runId: 'r1',
      name: 'deploy',
      status: 'pass',
      durationMs: 305_000,
      logDir: '/r/2026-05-01/deploy',
    });
    const events = recent().reverse(); // recent() returns newest first
    expect(events.map((e) => e.type)).toEqual([
      'e2e.test.started.r1',
      'e2e.test.completed.r1',
    ]);
  });

  it('respects subscribers — completion creates pending deliveries', () => {
    const setup = openBus({ dbPath, events: defineEvents({}) });
    setup.subscribe({
      name: 'claude-tool',
      pattern: 'e2e.run.completed.r99',
      handler: 'unused',
    });
    setup.close();

    emitRunCompleted({
      runId: 'r99',
      total: 1,
      passed: 1,
      failed: 0,
      durationMs: 1000,
      resultsDir: '/r',
    });

    const verify = openBus({ dbPath, events: defineEvents({}) });
    try {
      const pending = verify.pendingDeliveries();
      expect(pending).toHaveLength(1);
    } finally {
      verify.close();
    }
  });

  it('does not throw when the bus path is unwritable', () => {
    process.env.CELILO_EVENT_BUS_PATH = '/proc/no/such/place/events.db';
    expect(() =>
      emitRunStarted({
        runId: 'x',
        scenario: 'single-test',
        testNames: ['t'],
        moduleDirs: [],
        startedAt: 0,
      }),
    ).not.toThrow();
  });

  it('resolveBusPath returns null when no env is set and no celilo data dir exists', () => {
    delete process.env.CELILO_EVENT_BUS_PATH;
    process.env.CELILO_DATA_DIR = join(dir, 'no-such-dir-celilo-data');
    expect(resolveBusPath()).toBeNull();
    delete process.env.CELILO_DATA_DIR;
  });

  it('resolveBusPath uses CELILO_EVENT_BUS_PATH unconditionally', () => {
    process.env.CELILO_EVENT_BUS_PATH = '/tmp/cele2e-bus-resolve-test.db';
    expect(resolveBusPath()).toBe('/tmp/cele2e-bus-resolve-test.db');
  });
});
