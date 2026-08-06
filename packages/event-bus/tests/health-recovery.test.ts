import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { type Bus, openBus, recoverFromCrash, runDispatcher } from '../src/index';
import { defineEvents } from '../src/registry';
import { makeTempDb, must } from './helpers';

const events = defineEvents({ noop: z.object({}) });

describe('crash recovery + health', () => {
  let bus: Bus;
  let cleanup: () => void;

  beforeEach(() => {
    const t = makeTempDb();
    cleanup = t.cleanup;
    bus = openBus({ dbPath: t.path, events });
  });
  afterEach(async () => {
    if (bus.dispatcherStop) bus.dispatcherStop();
    bus.close();
    cleanup();
  });

  it('reports no_dispatcher when the heartbeat table is empty', () => {
    const h = bus.health();
    expect(h.status).toBe('no_dispatcher');
  });

  it('writes a heartbeat once the dispatcher runs', async () => {
    const handle = runDispatcher(bus, { pollIntervalMs: 50 });
    await new Promise((r) => setTimeout(r, 150));
    const h = bus.health();
    expect(h.status).toBe('healthy');
    expect(h.lastHeartbeatAgeMs).not.toBeNull();
    expect(must(h.lastHeartbeatAgeMs, 'a heartbeat age')).toBeLessThan(500);
    await handle.stop();
  });

  it('recovery resets stuck running rows from a prior crash', () => {
    bus.subscribe({
      name: 's',
      pattern: 'noop',
      handler: 'echo',
      timeoutMs: 1000,
    });
    bus.emit('noop', {});
    // Force the row into 'running' as if a dispatcher claimed it then died.
    const ancient = Date.now() - 10_000;
    bus.db.run(`UPDATE deliveries SET status = 'running', started_at = ?, attempts = 1`, [ancient]);
    bus.db.run(
      `INSERT INTO dispatcher_heartbeat (dispatcher_id, last_heartbeat, started_at, pid, version)
       VALUES (?, ?, ?, ?, ?)`,
      ['test', ancient, ancient, 99999, '0.0.0'],
    );
    const running = must(
      bus.db.query<{ status: string }, []>('SELECT status FROM deliveries').get(),
      'a delivery row',
    );
    expect(running.status).toBe('running');

    const result = recoverFromCrash(bus);
    expect(result.recovered).toBe(true);
    expect(result.stuckCount).toBe(1);
    const reset = must(
      bus.db.query<{ status: string }, []>('SELECT status FROM deliveries').get(),
      'a delivery row',
    );
    expect(reset.status).toBe('pending');
  });

  it('recovery is a no-op when there is no prior heartbeat', () => {
    const result = recoverFromCrash(bus);
    expect(result.recovered).toBe(false);
    expect(result.stuckCount).toBe(0);
  });
});
