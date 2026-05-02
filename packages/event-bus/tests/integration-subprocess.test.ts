import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { z } from 'zod';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { defineEvents } from '../src/registry';
import { openBus, type Bus } from '../src/bus';
import { drainOnce } from '../src/dispatcher';
import { makeTempDb } from './helpers';

const events = defineEvents({
  'echo': z.object({ msg: z.string() }),
});

describe('subprocess handler + CLI ack (integration)', () => {
  let bus: Bus;
  let cleanup: () => void;
  let sentinel: string;

  beforeEach(() => {
    const t = makeTempDb();
    cleanup = () => {
      try {
        unlinkSync(sentinel);
      } catch {
        /* ignore */
      }
      t.cleanup();
    };
    sentinel = join(t.path, '..', 'sentinel.json');
    bus = openBus({ dbPath: t.path, events });
  });
  afterEach(() => {
    bus.close();
    cleanup();
  });

  it('runs an unlinked handler and the CLI ack marks the delivery succeeded', async () => {
    const handlerPath = new URL('./fixtures/echo-handler.ts', import.meta.url).pathname;
    bus.subscribe({
      name: 'echo-sub',
      pattern: 'echo',
      handler: `bun ${handlerPath}`,
      timeoutMs: 10_000,
    });
    process.env.ECHO_SENTINEL = sentinel;
    bus.emit('echo', { msg: 'hello' });
    const result = await drainOnce(bus);
    delete process.env.ECHO_SENTINEL;

    expect(result.processed).toBe(1);
    expect(existsSync(sentinel)).toBe(true);
    const fixed = JSON.parse(readFileSync(sentinel, 'utf-8'));
    expect(fixed.payload).toEqual({ msg: 'hello' });

    const row = bus.db
      .query<{ status: string }, []>('SELECT status FROM deliveries')
      .get();
    expect(row!.status).toBe('succeeded');
  });
});
