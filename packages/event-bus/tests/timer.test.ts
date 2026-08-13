import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { type Bus, openBus } from '../src/bus';
import { defineEvents } from '../src/registry';
import { emitDueTimerTicks } from '../src/timer';
import { makeTempDb } from './helpers';

// Empty registry: timer.tick.* is emitted via emitRaw on schema-less
// buses (the dispatcher's CLI bus), so the tests mirror that shape.
const events = defineEvents({});

const T0 = 1_750_000_000_000;
const MIN = 60_000;

describe('emitDueTimerTicks', () => {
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

  function subscribe15m(): void {
    bus.subscribe({
      name: 'tick-listener',
      pattern: 'timer.tick.15m',
      handler: 'true',
    });
  }

  function eventsOfType(type: string): number {
    return bus.recentEvents({ limit: 100, type }).length;
  }

  it('emits nothing when no subscriber matches', () => {
    const emitted = emitDueTimerTicks(bus, T0);
    expect(emitted).toEqual([]);
    expect(eventsOfType('timer.tick.15m')).toBe(0);
  });

  it('emits a due tick exactly once for a matching subscriber', () => {
    subscribe15m();
    expect(emitDueTimerTicks(bus, T0)).toEqual(['timer.tick.15m']);
    // Immediately after: not due again.
    expect(emitDueTimerTicks(bus, T0 + 1000)).toEqual([]);
    expect(eventsOfType('timer.tick.15m')).toBe(1);
  });

  it('emits again once the interval has elapsed', () => {
    subscribe15m();
    emitDueTimerTicks(bus, T0);
    expect(emitDueTimerTicks(bus, T0 + 14 * MIN)).toEqual([]);
    expect(emitDueTimerTicks(bus, T0 + 15 * MIN)).toEqual(['timer.tick.15m']);
    expect(eventsOfType('timer.tick.15m')).toBe(2);
  });

  it('does not backfill missed ticks after downtime', () => {
    subscribe15m();
    emitDueTimerTicks(bus, T0);
    // A day of downtime → exactly one tick on resume, not 96.
    expect(emitDueTimerTicks(bus, T0 + 24 * 60 * MIN)).toEqual(['timer.tick.15m']);
    expect(emitDueTimerTicks(bus, T0 + 24 * 60 * MIN + 1000)).toEqual([]);
    expect(eventsOfType('timer.tick.15m')).toBe(2);
  });

  it('a wildcard subscriber (timer.tick.*) triggers every interval', () => {
    bus.subscribe({ name: 'all-ticks', pattern: 'timer.tick.*', handler: 'true' });
    const emitted = emitDueTimerTicks(bus, T0);
    expect(emitted.sort()).toEqual([
      'timer.tick.15m',
      'timer.tick.1d',
      'timer.tick.1h',
      'timer.tick.1m',
      'timer.tick.5m',
    ]);
  });

  it('1m is due a minute later, while 5m is not', () => {
    bus.subscribe({ name: 'one', pattern: 'timer.tick.1m', handler: 'true' });
    bus.subscribe({ name: 'five', pattern: 'timer.tick.5m', handler: 'true' });
    emitDueTimerTicks(bus, T0);
    expect(emitDueTimerTicks(bus, T0 + MIN)).toEqual(['timer.tick.1m']);
  });

  it('materializes a pending delivery for the tick', () => {
    subscribe15m();
    emitDueTimerTicks(bus, T0);
    const pending = bus.pendingDeliveries({ subscriber: 'tick-listener' });
    expect(pending.length).toBe(1);
  });

  it('payload carries interval and scheduled_at', () => {
    subscribe15m();
    emitDueTimerTicks(bus, T0);
    const [event] = bus.recentEvents({ limit: 1, type: 'timer.tick.15m' });
    expect(event.payload).toEqual({ interval: '15m', scheduled_at: T0 });
  });

  it('per-interval state is independent', () => {
    bus.subscribe({ name: 'five', pattern: 'timer.tick.5m', handler: 'true' });
    bus.subscribe({ name: 'fifteen', pattern: 'timer.tick.15m', handler: 'true' });
    emitDueTimerTicks(bus, T0);
    // 6 minutes later: 5m is due again, 15m is not.
    expect(emitDueTimerTicks(bus, T0 + 6 * MIN)).toEqual(['timer.tick.5m']);
  });
});
