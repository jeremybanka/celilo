/**
 * Recurrence gate for #580 — celilo-mgr ran two `celilo events run` processes
 * against one bus for 40 days, and nothing prevented, detected, or reported it.
 *
 * Three properties, in the order they matter:
 *   1. Two dispatchers on one bus execute each delivery exactly once.
 *   2. A second dispatcher refuses to start while the first process is alive.
 *   3. `health()` counts live dispatchers, so a duplicate is visible without `ps`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { type Bus, openBus } from '../src/bus';
import { runDispatcher } from '../src/dispatcher';
import { defineEvents } from '../src/registry';
import { makeTempDb } from './helpers';

const events = defineEvents({ work: z.object({ n: z.number() }) });

const handlerPath = new URL('./fixtures/tally-handler.ts', import.meta.url).pathname;

describe('concurrent dispatchers on one bus (#580)', () => {
  let dbPath: string;
  let tally: string;
  let cleanup: () => void;
  const open = (dispatcherId?: string): Bus => openBus({ dbPath, events, dispatcherId });

  beforeEach(() => {
    const t = makeTempDb();
    dbPath = t.path;
    cleanup = t.cleanup;
    tally = join(dbPath, '..', 'tally.txt');
    writeFileSync(tally, '');
    process.env.TALLY_FILE = tally;
  });

  afterEach(() => {
    delete process.env.TALLY_FILE;
    cleanup();
  });

  const tallyLines = (): string[] => readFileSync(tally, 'utf-8').split('\n').filter(Boolean);

  it('executes every delivery exactly once with two dispatchers running', async () => {
    // Distinct dispatcherIds so both are allowed to start: this asserts the
    // CLAIM path is exclusive on its own, independent of the refusal below.
    // If claiming ever stops being a compare-and-swap, this is what goes red.
    const a = open('host-a:1');
    const b = open('host-b:2');
    a.subscribe({
      name: 'tally',
      pattern: 'work',
      handler: `bun ${handlerPath}`,
      timeoutMs: 10_000,
    });

    const ids: number[] = [];
    for (let n = 0; n < 8; n++) ids.push(a.emit('work', { n }).id);

    const runA = runDispatcher(a, { pollIntervalMs: 1 });
    const runB = runDispatcher(b, { pollIntervalMs: 1 });
    try {
      const deadline = Date.now() + 15_000;
      while (tallyLines().length < ids.length && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      // Settle: give a racing second execution time to land if one exists.
      await new Promise((r) => setTimeout(r, 250));
    } finally {
      await runA.stop();
      await runB.stop();
    }

    const lines = tallyLines();
    expect(lines.length).toBe(ids.length);
    expect(new Set(lines).size).toBe(ids.length);
    a.close();
    b.close();
  }, 30_000);

  it('refuses to start while another dispatcher process is alive', () => {
    const peer = Bun.spawn({ cmd: ['sleep', '30'], stdout: 'ignore', stderr: 'ignore' });
    const bus = open();
    // A heartbeat row naming a REAL live process on this host — what the elder
    // celilo-mgr dispatcher looked like to the one that started 40 days later.
    bus.db.run(
      `INSERT INTO dispatcher_heartbeat (dispatcher_id, last_heartbeat, started_at, pid, version)
       VALUES (?, ?, ?, ?, ?)`,
      [`${hostname()}:${peer.pid}`, Date.now(), Date.now(), peer.pid, '0.0.0-test'],
    );

    try {
      expect(() => runDispatcher(bus)).toThrow(/another dispatcher is already running/);
      expect(bus.health().dispatcherCount).toBe(1); // the peer, not us — we never started
    } finally {
      peer.kill();
      bus.close();
    }
  });

  it('starts when the previous dispatcher is gone, and prunes its heartbeat', async () => {
    const dead = Bun.spawn({ cmd: ['true'], stdout: 'ignore', stderr: 'ignore' });
    await dead.exited;
    const bus = open();
    bus.db.run(
      `INSERT INTO dispatcher_heartbeat (dispatcher_id, last_heartbeat, started_at, pid, version)
       VALUES (?, ?, ?, ?, ?)`,
      [
        `${hostname()}:${dead.pid}`,
        Date.now() - 60_000,
        Date.now() - 60_000,
        dead.pid,
        '0.0.0-test',
      ],
    );

    const run = runDispatcher(bus, { pollIntervalMs: 5 });
    await run.stop();
    const rows = bus.db
      .query<{ dispatcher_id: string }, []>('SELECT dispatcher_id FROM dispatcher_heartbeat')
      .all();
    expect(rows.map((r) => r.dispatcher_id)).toEqual([bus.dispatcherId]);
    bus.close();
  });

  it('counts both dispatchers in health() so a duplicate is visible', () => {
    const bus = open();
    const peer = Bun.spawn({ cmd: ['sleep', '30'], stdout: 'ignore', stderr: 'ignore' });
    const now = Date.now();
    for (const [id, pid] of [
      [`${hostname()}:${process.pid}`, process.pid],
      [`${hostname()}:${peer.pid}`, peer.pid],
    ] as const) {
      bus.db.run(
        `INSERT INTO dispatcher_heartbeat (dispatcher_id, last_heartbeat, started_at, pid, version)
         VALUES (?, ?, ?, ?, ?)`,
        [id, now, now, pid, '0.0.0-test'],
      );
    }

    const health = bus.health();
    expect(health.dispatcherCount).toBe(2);
    expect(health.status).toBe('duplicate_dispatcher');
    expect(health.dispatchers.map((d) => d.pid).sort()).toEqual([process.pid, peer.pid].sort());
    peer.kill();
    bus.close();
  });
});
