import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { z } from 'zod';
import { defineEvents } from '../src/registry';
import { openBus, retentionSweep, type Bus } from '../src/index';
import { makeTempDb } from './helpers';

const events = defineEvents({ 'noop': z.object({}) });

describe('retentionSweep', () => {
  let bus: Bus;
  let cleanup: () => void;

  beforeEach(() => {
    const t = makeTempDb();
    cleanup = t.cleanup;
    bus = openBus({
      dbPath: t.path,
      events,
      retention: { eventsRetentionDays: 30, failedRetentionDays: 7 },
    });
  });
  afterEach(() => {
    bus.close();
    cleanup();
  });

  it('purges events whose deliveries are all terminal AND emitted_at is past retention', () => {
    bus.subscribe({ name: 's', pattern: 'noop', handler: 'unused' });
    const e1 = bus.emit('noop', {});
    const e2 = bus.emit('noop', {});
    // Mark e1's delivery succeeded; backdate the event to past retention.
    bus.db.run(
      `UPDATE deliveries SET status = 'succeeded', finished_at = ? WHERE event_id = ?`,
      [Date.now(), e1.id],
    );
    bus.db.run(`UPDATE events SET emitted_at = ? WHERE id = ?`, [
      Date.now() - 31 * 24 * 3600 * 1000,
      e1.id,
    ]);
    // e2 stays pending — must NOT be purged even though we backdate it.
    bus.db.run(`UPDATE events SET emitted_at = ? WHERE id = ?`, [
      Date.now() - 31 * 24 * 3600 * 1000,
      e2.id,
    ]);
    const result = retentionSweep(bus);
    expect(result.eventsDeleted).toBe(1);
    expect(bus.getEvent(e1.id)).toBeNull();
    expect(bus.getEvent(e2.id)).not.toBeNull();
  });

  it('purges abandoned deliveries past failed retention', () => {
    bus.subscribe({ name: 's', pattern: 'noop', handler: 'unused' });
    const e = bus.emit('noop', {});
    bus.db.run(
      `UPDATE deliveries SET status = 'abandoned', finished_at = ? WHERE event_id = ?`,
      [Date.now() - 8 * 24 * 3600 * 1000, e.id],
    );
    const result = retentionSweep(bus);
    expect(result.abandonedDeletedDeliveries).toBe(1);
  });
});
