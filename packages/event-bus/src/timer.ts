/**
 * Timer events — the bus's scheduler surface
 * (designs/DISPATCHER_DAEMON_AND_TIMER_EVENTS.md B1).
 *
 * The running dispatcher calls `emitDueTimerTicks` every loop tick.
 * For each interval in the fixed menu it emits a `timer.tick.<name>`
 * event when BOTH hold:
 *
 *   1. at least one subscriber pattern matches the type — no
 *      subscribers means no junk events filling the bus, and
 *   2. the interval has elapsed since the last emission, tracked in
 *      the `timer_state` table (NOT the retention-swept events table).
 *
 * Missed ticks are never backfilled: a bus that was down for a day
 * gets one `timer.tick.15m` when the dispatcher returns, not 96.
 * Modules consume ticks through ordinary manifest `subscriptions:`,
 * e.g. `{ pattern: timer.tick.15m, hook: refresh_registrations }`.
 *
 * The menu is deliberately fixed: arbitrary per-subscriber intervals
 * would mean parsing periods out of the subscriber table; four named
 * intervals keep the contract dumb and greppable.
 */

import type { Bus } from './bus';

export interface TimerInterval {
  /** Interval name as it appears in the event type (`timer.tick.<name>`). */
  name: string;
  ms: number;
}

export const TIMER_INTERVALS: readonly TimerInterval[] = [
  { name: '5m', ms: 5 * 60_000 },
  { name: '15m', ms: 15 * 60_000 },
  { name: '1h', ms: 60 * 60_000 },
  { name: '1d', ms: 24 * 60 * 60_000 },
];

export interface TimerTickPayload {
  interval: string;
  scheduled_at: number;
}

/**
 * Emit every due, subscribed-to timer tick. Returns the event types
 * emitted (mainly for tests/logging). `now` is injectable for tests.
 */
export function emitDueTimerTicks(bus: Bus, now: number = Date.now()): string[] {
  const emitted: string[] = [];
  for (const { name, ms } of TIMER_INTERVALS) {
    const type = `timer.tick.${name}`;
    if (!bus.hasSubscriberMatching(type)) continue;

    const last = bus.db
      .query<{ last_emitted_at: number }, [string]>(
        'SELECT last_emitted_at FROM timer_state WHERE interval = ?',
      )
      .get(name);
    if (last && now - last.last_emitted_at < ms) continue;

    const payload: TimerTickPayload = { interval: name, scheduled_at: now };
    bus.emitRaw(type, payload, { emittedBy: 'dispatcher-timer' });
    bus.db.run(
      `INSERT INTO timer_state (interval, last_emitted_at) VALUES (?, ?)
       ON CONFLICT(interval) DO UPDATE SET last_emitted_at = excluded.last_emitted_at`,
      [name, now],
    );
    emitted.push(type);
  }
  return emitted;
}
