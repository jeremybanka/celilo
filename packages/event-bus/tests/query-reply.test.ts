import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { type Bus, openBus } from '../src/bus';
import { drainOnce } from '../src/dispatcher';
import { defineEvents } from '../src/registry';
import { makeTempDb } from './helpers';

const events = defineEvents({
  'domain.handler': {
    payload: z.object({ domain: z.string() }),
    replies: z.object({ module: z.string() }),
  },
});

describe('query / reply', () => {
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

  it('returns replies that match the query event id (expect: first)', async () => {
    bus.subscribe({ name: 'caddy-resp', pattern: 'domain.handler', handler: 'unused' });
    bus.onEvent('caddy-resp', (event) => {
      bus.reply(event as never, { module: 'caddy' } as never);
    });

    const queryPromise = bus.query(
      'domain.handler',
      { domain: 'foo.com' },
      {
        timeoutMs: 1000,
        expect: 'first',
      },
    );

    // The dispatcher would ordinarily pick this up; in-process, we
    // drain explicitly. drainOnce is sync-completion so the reply lands
    // before query's timeout fires.
    await drainOnce(bus);

    const replies = await queryPromise;
    expect(replies).toHaveLength(1);
    expect((replies[0].payload as { module: string }).module).toBe('caddy');
  });

  it('aggregates multiple replies with expect: all', async () => {
    bus.subscribe({ name: 'r1', pattern: 'domain.handler', handler: 'u' });
    bus.subscribe({ name: 'r2', pattern: 'domain.handler', handler: 'u' });
    bus.onEvent('r1', (event) => {
      bus.reply(event as never, { module: 'caddy' } as never);
    });
    bus.onEvent('r2', (event) => {
      bus.reply(event as never, { module: 'haproxy' } as never);
    });

    const queryPromise = bus.query(
      'domain.handler',
      { domain: 'foo.com' },
      {
        timeoutMs: 1000,
        expect: 'all',
      },
    );
    await drainOnce(bus);
    // Wait the timeout for 'all' — there's no count target.
    const replies = await queryPromise;
    expect(replies).toHaveLength(2);
    const modules = replies.map((r) => (r.payload as { module: string }).module).sort();
    expect(modules).toEqual(['caddy', 'haproxy']);
  });

  it('resolves on timeout when no replies arrive', async () => {
    const start = Date.now();
    const replies = await bus.query(
      'domain.handler',
      { domain: 'silent.com' },
      {
        timeoutMs: 100,
        expect: 'first',
      },
    );
    expect(replies).toHaveLength(0);
    expect(Date.now() - start).toBeGreaterThanOrEqual(90);
  });

  it('sees replies that another process wrote (polling)', async () => {
    // Cross-process simulation: open a separate Bus instance against the
    // same DB. The first instance's bus.query won't get an in-process
    // watch fired (the reply is emitted from the other instance). The
    // polling path is the only way it can see the reply — if this test
    // fails, the cross-process query/reply contract is broken and the
    // celilo interview flow wouldn't work either.
    const queryPromise = bus.query(
      'domain.handler',
      { domain: 'cross.example' },
      { timeoutMs: 5_000, pollIntervalMs: 50 },
    );
    // Give the query a tick to emit + register watch + start polling.
    await new Promise((r) => setTimeout(r, 100));

    const otherBus = openBus({
      dbPath: (bus.db as unknown as { filename: string }).filename,
      events,
    });
    try {
      const queryEvent = otherBus.recentEvents({
        type: 'domain.handler',
        limit: 1,
      })[0];
      expect(queryEvent).toBeDefined();
      otherBus.reply(queryEvent as never, { module: 'cross-responder' } as never);
    } finally {
      otherBus.close();
    }

    const replies = await queryPromise;
    expect(replies).toHaveLength(1);
    expect((replies[0].payload as { module: string }).module).toBe('cross-responder');
  });
});
