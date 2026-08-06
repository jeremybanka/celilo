import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { type Bus, openBus } from '../src/bus';
import { drainOnce } from '../src/dispatcher';
import { defineEvents } from '../src/registry';
import { makeTempDb, must } from './helpers';

const events = defineEvents({
  echo: z.object({ msg: z.string() }),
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

    const row = bus.db.query<{ status: string }, []>('SELECT status FROM deliveries').get();
    expect(must(row, 'the delivery row').status).toBe('succeeded');
  });

  // A handler that reports its failure on stdout (the celilo CLI does) used to
  // record a bare "handler exited with code 1" — which is how a poll failing
  // identically every 15m looked like one that never ran at all.
  it('records the handler output tail when a failing handler only spoke on stdout', async () => {
    const failPath = new URL('./fixtures/stdout-fail-handler.ts', import.meta.url).pathname;
    bus.subscribe({
      name: 'noisy-stdout',
      pattern: 'echo',
      handler: `bun ${failPath}`,
      maxAttempts: 1,
      timeoutMs: 10_000,
    });
    bus.emit('echo', { msg: 'hi' });
    await drainOnce(bus);

    const row = bus.db
      .query<{ status: string; last_error: string }, []>(
        'SELECT status, last_error FROM deliveries',
      )
      .get();
    const delivery = must(row, 'the delivery row');
    expect(delivery.status).toBe('abandoned');
    expect(delivery.last_error).toContain('Module not found: 5517');
  });
});
