import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { type Bus, openBus } from '../src/bus';
import { drainOnce } from '../src/dispatcher';
import { defineEvents } from '../src/registry';
import { makeTempDb, must } from './helpers';

const events = defineEvents({
  'job.run': z.object({ id: z.number() }),
});

describe('dispatcher / drainOnce with in-process onEvent', () => {
  let bus: Bus;
  let cleanup: () => void;

  beforeEach(() => {
    const t = makeTempDb();
    cleanup = t.cleanup;
    bus = openBus({ dbPath: t.path, events });
  });
  afterEach(() => {
    bus.close();
    cleanup();
  });

  it('runs handler for a pending delivery and marks succeeded', async () => {
    const ran: number[] = [];
    bus.subscribe({ name: 'job-runner', pattern: 'job.run', handler: 'unused' });
    bus.onEvent('job-runner', (event) => {
      ran.push((event.payload as { id: number }).id);
    });
    bus.emit('job.run', { id: 7 });
    const result = await drainOnce(bus);
    expect(result.processed).toBe(1);
    expect(ran).toEqual([7]);
    const remaining = bus.pendingDeliveries();
    expect(remaining).toHaveLength(0);
  });

  it('retries a failing handler with exponential backoff', async () => {
    let calls = 0;
    bus.subscribe({
      name: 'flaky',
      pattern: 'job.run',
      handler: 'unused',
      maxAttempts: 3,
      timeoutMs: 5_000,
    });
    bus.onEvent('flaky', () => {
      calls++;
      throw new Error('nope');
    });
    bus.emit('job.run', { id: 1 });
    await drainOnce(bus);
    expect(calls).toBe(1);
    // After one failed attempt, the row should be pending again with a future next_attempt_at.
    const all = bus.db
      .query<
        {
          status: string;
          attempts: number;
          next_attempt_at: number | null;
        },
        []
      >('SELECT status, attempts, next_attempt_at FROM deliveries')
      .all();
    expect(all).toHaveLength(1);
    expect(all[0].status).toBe('pending');
    expect(all[0].attempts).toBe(1);
    expect(must(all[0].next_attempt_at, 'a scheduled retry')).toBeGreaterThan(Date.now());
  });

  it('abandons a delivery after maxAttempts failures', async () => {
    bus.subscribe({
      name: 'always-fails',
      pattern: 'job.run',
      handler: 'unused',
      maxAttempts: 2,
      timeoutMs: 5_000,
    });
    bus.onEvent('always-fails', () => {
      throw new Error('always');
    });
    bus.emit('job.run', { id: 1 });
    // First attempt — pending after with backoff.
    await drainOnce(bus);
    // Force the next_attempt_at to now so we can drain again immediately.
    bus.db.run("UPDATE deliveries SET next_attempt_at = 0 WHERE status = 'pending'");
    await drainOnce(bus);
    const row = bus.db
      .query<{ status: string; attempts: number }, []>('SELECT status, attempts FROM deliveries')
      .get();
    const delivery = must(row, 'the delivery row');
    expect(delivery.status).toBe('abandoned');
    expect(delivery.attempts).toBe(2);
  });

  it('processes multiple deliveries concurrently', async () => {
    bus.subscribe({ name: 'slow', pattern: 'job.run', handler: 'unused' });
    let live = 0;
    let maxLive = 0;
    bus.onEvent('slow', async () => {
      live++;
      maxLive = Math.max(maxLive, live);
      await new Promise((r) => setTimeout(r, 30));
      live--;
    });
    for (let i = 0; i < 6; i++) bus.emit('job.run', { id: i });
    await drainOnce(bus, { concurrency: 4 });
    expect(maxLive).toBeGreaterThanOrEqual(2);
    expect(maxLive).toBeLessThanOrEqual(4);
  });
});
