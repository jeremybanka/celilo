import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { z } from 'zod';
import { defineEvents } from '../src/registry';
import { openBus, type Bus } from '../src/bus';
import { makeTempDb } from './helpers';

const events = defineEvents({
  'deploy.completed.lunacycle': z.object({ version: z.string() }),
  'deploy.completed.authentik': z.object({ version: z.string() }),
  'deploy.failed.lunacycle': z.object({ reason: z.string() }),
});

describe('subscribe + materialize', () => {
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

  it('creates a delivery row when an event matches a persistent subscriber', () => {
    bus.subscribe({
      name: 'smoke',
      pattern: 'deploy.completed.lunacycle',
      handler: 'echo handler',
    });
    const e = bus.emit('deploy.completed.lunacycle', { version: '1.0' });
    const pending = bus.pendingDeliveries();
    expect(pending).toHaveLength(1);
    expect(pending[0].eventId).toBe(e.id);
  });

  it('re-subscribing with the same name updates the row, no new row', () => {
    bus.subscribe({
      name: 'smoke',
      pattern: 'deploy.completed.lunacycle',
      handler: 'echo first',
    });
    bus.subscribe({
      name: 'smoke',
      pattern: 'deploy.failed.lunacycle',
      handler: 'echo second',
    });
    const sub = bus.getSubscriberByName('smoke');
    expect(sub).toBeDefined();
    expect(sub!.pattern).toBe('deploy.failed.lunacycle');
    expect(sub!.handler).toBe('echo second');
    const all = bus.db
      .query<{ count: number }, []>('SELECT COUNT(*) AS count FROM subscribers')
      .get();
    expect(all!.count).toBe(1);
  });

  it('matches glob patterns and respects single-segment semantics', () => {
    bus.subscribe({
      name: 'all-completed',
      pattern: 'deploy.completed.*',
      handler: 'echo',
    });
    bus.emit('deploy.completed.lunacycle', { version: '1.0' });
    bus.emit('deploy.completed.authentik', { version: '2.0' });
    bus.emit('deploy.failed.lunacycle', { reason: 'oops' });
    const pending = bus.pendingDeliveries();
    expect(pending).toHaveLength(2);
  });

  it('unsubscribe deletes the subscriber and its deliveries', () => {
    bus.subscribe({
      name: 'smoke',
      pattern: 'deploy.completed.lunacycle',
      handler: 'echo',
    });
    bus.emit('deploy.completed.lunacycle', { version: '1.0' });
    expect(bus.pendingDeliveries()).toHaveLength(1);
    bus.unsubscribe('smoke');
    expect(bus.pendingDeliveries()).toHaveLength(0);
    expect(bus.getSubscriberByName('smoke')).toBeNull();
  });
});

describe('watch (transient)', () => {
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

  it('fires on matching events and not on non-matching', async () => {
    const seen: string[] = [];
    const w = bus.watch('deploy.completed.*', (event) => {
      seen.push(event.type);
    });
    bus.emit('deploy.completed.lunacycle', { version: '1.0' });
    bus.emit('deploy.failed.lunacycle', { reason: 'x' });
    bus.emit('deploy.completed.authentik', { version: '2.0' });
    // Watch handlers run async; flush microtasks.
    await new Promise((r) => setTimeout(r, 10));
    expect(seen.sort()).toEqual([
      'deploy.completed.authentik',
      'deploy.completed.lunacycle',
    ]);
    w.close();
  });

  it('close() stops further callbacks', async () => {
    const seen: string[] = [];
    const w = bus.watch('**', (event) => {
      seen.push(event.type);
    });
    bus.emit('deploy.completed.lunacycle', { version: '1.0' });
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toHaveLength(1);
    w.close();
    bus.emit('deploy.completed.authentik', { version: '2.0' });
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toHaveLength(1);
  });
});
