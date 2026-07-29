/**
 * The notification-transport interview responder.
 *
 * Watches `interview.required.*` (and the config/ensure/aspect families), sends
 * the question to a route, and publishes the operator's reply back to the
 * waiting deploy via `bus.reply`.
 *
 * POLLS rather than watching, and that is not a style choice.
 * `bus.watch` only fires for in-process emissions — `remote-responder.ts` can
 * use it because it runs inside the process doing the deploy. This responder
 * lives in the long-running daemon and must see questions raised by ANY
 * process, so it queries the events table for questions that have no reply
 * yet. Same reason the inbound path polls.
 *
 * The "ask" takes minutes on someone's phone rather than milliseconds on a
 * TTY. That is fine: the interview flow has no timeout by design ("the deploy
 * waits indefinitely for a responder"), which is what makes a phone a viable
 * answering device at all.
 *
 * Additive, never exclusive: a terminal responder wins when stdin is a TTY, so
 * a deploy started from a laptop is answered there rather than appearing to
 * hang while waiting for a text.
 */

import { type Bus, defineEvents, openBus } from '@celilo/event-bus';
import type { DbClient } from '../../db/client';
import type { Route } from '../../db/schema';
import {
  composeInterviewBody,
  decideInterviewDelivery,
  parseInterviewAnswer,
} from './interview-responder';
import type { NotificationTransport } from './notifier';
import { mintDelivery } from './tokens';

const NO_SCHEMAS = defineEvents({});

/** Families a deploy can block on. `secret.*` is watched so it can be REFUSED. */
const INTERVIEW_PATTERNS = [
  'interview.required.*.*',
  'config.required.*.*',
  'ensure.required.*.*',
  'aspect.required.*.*',
  'secret.required.*.*',
] as const;

export interface NotificationResponderOptions {
  db: DbClient;
  busDbPath: string;
  /** Ack-capable routes, in the order questions should be offered. */
  routes: Route[];
  transportFor(route: Route): NotificationTransport;
  /** True when a terminal responder is available (D12). */
  hasTty(): boolean;
  now(): Date;
  ttlMs: number;
  /** Called when a question is declined, so the reason is not lost. */
  onDeclined?(eventType: string, reason: string): void;
}

export interface NotificationResponderHandle {
  stop(): void;
  /** Deliver any unanswered questions. Returns how many were sent. */
  poll(): Promise<number>;
  /** Answer a pending interview from an inbound reply. Returns true if matched. */
  answer(body: string): boolean;
}

interface PendingRow {
  id: number;
  type: string;
  payload: string;
}

interface PendingQuestion {
  eventId: number;
  eventType: string;
  token: string;
}

/**
 * Attach the responder to the bus.
 *
 * Pending questions are held in memory rather than persisted: if this process
 * dies the deploy is still blocked and the question is still on the bus, so a
 * restarted responder re-delivers it. Persisting would risk answering a
 * question whose deploy has since been abandoned.
 */
export function startNotificationResponder(
  opts: NotificationResponderOptions,
): NotificationResponderHandle {
  const bus: Bus = openBus({ dbPath: opts.busDbPath, events: NO_SCHEMAS });
  const pending: PendingQuestion[] = [];
  const delivered = new Set<number>();

  /**
   * Questions with no reply yet.
   *
   * `reply_for` on a reply event points at the question, so "unanswered" is
   * simply the absence of such a row. Matching on the family prefixes keeps
   * this from picking up unrelated traffic.
   */
  function unanswered(): PendingRow[] {
    return bus.db
      .query(
        `SELECT id, type, payload FROM events
          WHERE reply_for IS NULL
            AND (${INTERVIEW_PATTERNS.map(() => 'type LIKE ?').join(' OR ')})
            AND NOT EXISTS (SELECT 1 FROM events r WHERE r.reply_for = events.id)
          ORDER BY id ASC`,
      )
      .all(...INTERVIEW_PATTERNS.map((p) => `${p.replace(/\*\.\*$/, '')}%`)) as PendingRow[];
  }

  return {
    stop() {
      bus.close();
    },

    async poll(): Promise<number> {
      let count = 0;
      for (const row of unanswered()) {
        // Deliver a given question once. A restart re-delivers, which is the
        // right trade: the deploy is still blocked either way, and a duplicate
        // question is recoverable while a silently-dropped one is not.
        if (delivered.has(row.id)) continue;

        const decision = decideInterviewDelivery({
          eventType: row.type,
          hasTty: opts.hasTty(),
          hasBidirectionalRoute: opts.routes.length > 0,
        });

        if (!decision.deliver) {
          delivered.add(row.id);
          opts.onDeclined?.(row.type, decision.reason ?? 'declined');
          continue;
        }

        const route = opts.routes[0];
        const payload = JSON.parse(row.payload) as {
          scope?: string;
          key?: string;
          description?: string;
        };

        const delivery = mintDelivery(opts.db, {
          kind: 'interview',
          // A BUS event id, not an alerts row — the two share this table and
          // differ only in what targetId points at.
          targetId: String(row.id),
          routeId: route.id,
          now: opts.now(),
          ttlMs: opts.ttlMs,
        });

        pending.push({ eventId: row.id, eventType: row.type, token: delivery.token });
        delivered.add(row.id);

        await opts.transportFor(route).send({
          address: route.address,
          body: composeInterviewBody({
            scope: payload.scope ?? row.type,
            key: payload.key ?? 'value',
            description: payload.description,
            token: delivery.token,
          }),
        });
        count++;
      }
      return count;
    },

    answer(body: string): boolean {
      for (let i = 0; i < pending.length; i++) {
        const question = pending[i];
        const value = parseInterviewAnswer(body, question.token);
        if (value === null) continue;

        bus.emitRaw(
          `${question.eventType}.reply`,
          { value },
          { replyFor: question.eventId, emittedBy: 'celilo-notification-responder' },
        );
        pending.splice(i, 1);
        return true;
      }
      return false;
    },
  };
}
