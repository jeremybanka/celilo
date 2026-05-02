import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineEvents, openBus } from '@celilo/event-bus';
import {
  handleEventsAck,
  handleEventsDrain,
  handleEventsEmit,
  handleEventsFail,
  handleEventsListPending,
  handleEventsListSubscribers,
  handleEventsRepair,
  handleEventsStatus,
  handleEventsTail,
} from './events';

describe('celilo events command handlers', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'events-cmd-test-'));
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

  it('status reports no_dispatcher on a fresh bus', async () => {
    const result = await handleEventsStatus();
    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    const data = result.data as { status: string };
    expect(data.status).toBe('no_dispatcher');
  });

  it('emit + tail roundtrips an event', async () => {
    const emit = await handleEventsEmit(['custom.event.foo', '{"x":1}'], { 'emitted-by': 'test' });
    expect(emit.success).toBe(true);
    const tail = await handleEventsTail([], { limit: '10' });
    expect(tail.success).toBe(true);
    if (!tail.success) throw new Error('expected success');
    const events = tail.data as Array<{ type: string; payload: unknown }>;
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('custom.event.foo');
    expect(events[0].payload).toEqual({ x: 1 });
  });

  it('list-subscribers and list-pending reflect bus state', async () => {
    const setupBus = openBus({ dbPath, events: defineEvents({}) });
    setupBus.subscribe({ name: 'test-sub', pattern: 'foo.*', handler: 'echo' });
    setupBus.emitRaw('foo.bar', { v: 1 });
    setupBus.close();

    const subs = await handleEventsListSubscribers();
    expect(subs.success).toBe(true);
    if (!subs.success) throw new Error('expected success');
    expect((subs.data as { name: string }[])[0].name).toBe('test-sub');

    const pending = await handleEventsListPending([], {});
    expect(pending.success).toBe(true);
    if (!pending.success) throw new Error('expected success');
    expect(pending.data as unknown[]).toHaveLength(1);
  });

  it('drain on an empty queue returns processed: 0', async () => {
    // The CLI drain path opens its own bus, so it can't reach an in-process
    // onEvent registered on a separate bus instance. Spawn-based handler
    // exercise lives in the bus library's own integration tests; here we
    // assert the CLI plumbing returns the bus result shape.
    const result = await handleEventsDrain([], {});
    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    expect((result.data as { processed: number }).processed).toBe(0);
  });

  it('ack marks a running delivery succeeded', async () => {
    const setupBus = openBus({ dbPath, events: defineEvents({}) });
    setupBus.subscribe({ name: 's', pattern: 'foo', handler: 'echo' });
    setupBus.emitRaw('foo', {});
    // Force delivery to running state as if the dispatcher had claimed it.
    setupBus.db.run("UPDATE deliveries SET status = 'running', started_at = ?, attempts = 1", [
      Date.now(),
    ]);
    setupBus.close();

    const ack = await handleEventsAck(['1'], {});
    expect(ack.success).toBe(true);

    const verify = openBus({ dbPath, events: defineEvents({}) });
    try {
      const row = verify.db.query<{ status: string }, []>('SELECT status FROM deliveries').get();
      expect(row?.status).toBe('succeeded');
    } finally {
      verify.close();
    }
  });

  it('fail with --no-retry abandons the delivery', async () => {
    const setupBus = openBus({ dbPath, events: defineEvents({}) });
    setupBus.subscribe({ name: 's', pattern: 'foo', handler: 'echo' });
    setupBus.emitRaw('foo', {});
    setupBus.db.run("UPDATE deliveries SET status = 'running', started_at = ?, attempts = 3", [
      Date.now(),
    ]);
    setupBus.close();

    const result = await handleEventsFail(['1'], { error: 'bad', 'no-retry': true });
    expect(result.success).toBe(true);

    const verify = openBus({ dbPath, events: defineEvents({}) });
    try {
      const row = verify.db.query<{ status: string }, []>('SELECT status FROM deliveries').get();
      expect(row?.status).toBe('abandoned');
    } finally {
      verify.close();
    }
  });

  it('ack errors out with no running delivery and no --subscriber', async () => {
    const setupBus = openBus({ dbPath, events: defineEvents({}) });
    setupBus.emitRaw('orphan', {});
    setupBus.close();
    const result = await handleEventsAck(['1'], {});
    expect(result.success).toBe(false);
  });

  it('repair runs the recovery sweep', async () => {
    const setupBus = openBus({ dbPath, events: defineEvents({}) });
    setupBus.subscribe({ name: 's', pattern: 'foo', handler: 'echo', timeoutMs: 100 });
    setupBus.emitRaw('foo', {});
    const ancient = Date.now() - 60_000;
    setupBus.db.run("UPDATE deliveries SET status = 'running', started_at = ?, attempts = 1", [
      ancient,
    ]);
    setupBus.db.run(
      `INSERT INTO dispatcher_heartbeat (dispatcher_id, last_heartbeat, started_at, pid, version)
         VALUES (?, ?, ?, ?, ?)`,
      ['ghost', ancient, ancient, 99999, '0.0.0'],
    );
    setupBus.close();

    const result = await handleEventsRepair();
    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    expect((result.data as { recovered: boolean }).recovered).toBe(true);
    expect((result.data as { stuckCount: number }).stuckCount).toBe(1);
  });
});
