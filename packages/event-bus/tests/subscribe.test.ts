import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { z } from 'zod';
import { defineEvents } from '../src/registry';
import { openBus, type Bus } from '../src/bus';
import { makeTempDb } from './helpers';

const events = defineEvents({
  'deploy.completed.lunacycle': z.object({ version: z.string() }),
  'deploy.completed.authentik': z.object({ version: z.string() }),
  'deploy.failed.lunacycle': z.object({ reason: z.string() }),
  // Used by the snake_case-segment test to confirm `_` is escaped
  // in the LIKE pre-filter rather than treated as a wildcard.
  'secret.required.lunacycle.admin_password': z.object({}),
  'secret.required.lunacycle.adminXpassword': z.object({}),
  'secret.required.lunacycle.session_token': z.object({}),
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

  it('deliveriesForEvent returns one row per matching subscriber, empty when none match', () => {
    bus.subscribe({ name: 'a', pattern: 'deploy.completed.*', handler: 'echo a' });
    bus.subscribe({ name: 'b', pattern: 'deploy.completed.lunacycle', handler: 'echo b' });

    const matched = bus.emit('deploy.completed.lunacycle', { version: '1.0' });
    expect(bus.deliveriesForEvent(matched.id)).toHaveLength(2);

    const unmatched = bus.emit('deploy.failed.lunacycle', { reason: 'oops' });
    expect(bus.deliveriesForEvent(unmatched.id)).toHaveLength(0);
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

  it('matches snake_case literal segments via SQL LIKE ESCAPE', () => {
    // `_` is a SQL LIKE wildcard ("any single char"). The pattern
    // compiler escapes `_` and the materializeDeliveries query uses
    // `ESCAPE '\'` so the literal underscore is honored, not treated
    // as a wildcard. Without the escape, the third event would also
    // match (matching 'admin?password' for any single char).
    bus.subscribe({
      name: 'admin-pw',
      pattern: 'secret.required.lunacycle.admin_password',
      handler: 'echo',
    });
    bus.emit('secret.required.lunacycle.admin_password', {});
    bus.emit('secret.required.lunacycle.adminXpassword', {}); // would match without escape
    bus.emit('secret.required.lunacycle.session_token', {});
    const pending = bus.pendingDeliveries();
    expect(pending).toHaveLength(1);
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
