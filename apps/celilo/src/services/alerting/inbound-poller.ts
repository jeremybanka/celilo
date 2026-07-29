/**
 * The inbound poller — reading replies back off a transport.
 *
 * celilo-mgr polls the transport; the transport never calls in. That direction
 * matters: an inbound webhook would need public HTTPS, which means caddy, DNS
 * and a certificate — so the ack path would depend on the very infrastructure
 * being paged about. Polling needs none of it.
 *
 * Runs on a short interval (seconds, not the five-minute sweep) because "I
 * texted ack and nothing happened" is the whole experience being bought here.
 * It is an ordinary interval inside an already-supervised process, not a new
 * bus primitive.
 */

import type { InboundMessage, NotificationCapability } from '@celilo/capabilities';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { DbClient } from '../../db/client';
import { type Route, modules, notificationDeliveries, people, routes } from '../../db/schema';
import { loadCapabilityFunctions } from '../../hooks/capability-loader';
import { createCapturingLogger } from '../../hooks/logger';
import { type AckResult, acknowledgeAlert } from './ack';
import { interpretInbound } from './inbound';
import { parseInterviewAnswer } from './interview-responder';
import type { NotificationTransport } from './notifier';
import { composeAckBroadcastBody } from './notifier';
import { consumeDelivery } from './tokens';

export interface InboundPollDeps {
  /** Receive from one transport module, or null when it cannot be reached. */
  receiveFrom(
    transportModuleId: string,
    cursor: string | null,
  ): Promise<{ messages: InboundMessage[]; cursor: string | null } | null>;
  /** Persisted receive cursor per transport. */
  readCursor(transportModuleId: string): string | null;
  writeCursor(transportModuleId: string, cursor: string | null): void;
  now(): Date;
  /**
   * Transport for a route, so an ack can be broadcast to everyone else paged.
   * Optional: an installation with no send path still acks correctly, it just
   * cannot tell the others.
   */
  transportFor?(route: Route): NotificationTransport;
  /**
   * Publish an interview answer against the waiting bus question. Optional:
   * an installation with no responder attached still acks alerts, it just
   * cannot answer deploy questions.
   */
  answerInterview?(eventId: string, value: string): void;
}

export interface InboundPollReport {
  transportsPolled: number;
  messagesRead: number;
  acked: number;
  ignored: number;
  rejected: number;
  /** Routes told that someone else took the alert. */
  broadcast: number;
  /** Deploy questions answered from a phone. */
  answered: number;
}

/** Transports that have at least one route pointing at them. */
export function transportsWithRoutes(db: DbClient): string[] {
  const ids = new Set(
    db
      .select({ id: routes.transportModuleId })
      .from(routes)
      .where(eq(routes.enabled, true))
      .all()
      .map((r) => r.id),
  );
  return [...ids];
}

/**
 * Poll every transport once and apply what came back.
 *
 * At-least-once is fine and exactly-once is not attempted: the cursor is
 * persisted after processing, so a crash mid-batch replays it. Every action
 * below is idempotent — consuming an already-consumed token finds nothing,
 * and acking an already-acked alert re-writes the same row — so a replay is
 * harmless. Trying for exactly-once would add machinery to prevent something
 * that does not hurt.
 */
export async function pollInbound(db: DbClient, deps: InboundPollDeps): Promise<InboundPollReport> {
  const report: InboundPollReport = {
    transportsPolled: 0,
    messagesRead: 0,
    acked: 0,
    ignored: 0,
    rejected: 0,
    broadcast: 0,
    answered: 0,
  };

  for (const transportId of transportsWithRoutes(db)) {
    const received = await deps.receiveFrom(transportId, deps.readCursor(transportId));
    report.transportsPolled++;
    // A transport that cannot be reached is not an error here — its own
    // health check is what reports that, and one dead transport must not stop
    // the others from being read.
    if (!received) continue;

    for (const message of received.messages) {
      report.messagesRead++;

      const outcome = interpretInbound(db, {
        senderAddress: message.senderAddress,
        body: message.body,
        now: deps.now(),
        outstandingForRoute: (routeId) => outstandingAlertDeliveries(db, routeId, deps.now()),
      });

      if (outcome.action === 'ignored') {
        report.ignored++;
        continue;
      }
      if (outcome.action === 'rejected') {
        report.rejected++;
        continue;
      }

      // An interview reply IS the answer rather than an acknowledgement —
      // same token table, same sender check, different meaning for the body.
      if (outcome.delivery.kind === 'interview') {
        const value = parseInterviewAnswer(message.body, outcome.delivery.token);
        if (!value || !deps.answerInterview) {
          report.rejected++;
          continue;
        }
        consumeDelivery(db, outcome.delivery.id, deps.now());
        deps.answerInterview(outcome.delivery.targetId, value);
        report.answered++;
        continue;
      }

      // Consume first: a token is single-use, and a crash after acking but
      // before consuming would let the same token act twice.
      consumeDelivery(db, outcome.delivery.id, deps.now());
      const ack = acknowledgeAlert(
        db,
        outcome.delivery.targetId,
        outcome.route.personId,
        deps.now(),
      );
      report.acked++;

      // Everyone else who was paged is still expecting to act. Telling them is
      // the entire point of a per-delivery token — it is what makes the reply
      // identify a PERSON rather than just an alert.
      if (ack) report.broadcast += await broadcastAck(db, ack, deps);
    }

    deps.writeCursor(transportId, received.cursor);
  }

  return report;
}

/**
 * Tell every other paged route who took the alert.
 *
 * Best-effort per route: one unreachable phone must not stop the others being
 * told, and the ack itself has already been recorded either way.
 */
async function broadcastAck(db: DbClient, ack: AckResult, deps: InboundPollDeps): Promise<number> {
  if (!deps.transportFor || ack.broadcastTo.length === 0) return 0;

  const acknowledger = ack.alert.ackedBy
    ? db.select().from(people).where(eq(people.id, ack.alert.ackedBy)).get()?.name
    : undefined;

  let sent = 0;
  for (const routeId of ack.broadcastTo) {
    const route = db.select().from(routes).where(eq(routes.id, routeId)).get();
    if (!route) continue;
    try {
      await deps.transportFor(route).send({
        address: route.address,
        body: composeAckBroadcastBody(ack.alert, acknowledger ?? 'Someone'),
      });
      sent++;
    } catch {
      // See above: the ack stands regardless of who could be reached.
    }
  }
  return sent;
}

/**
 * Live alert deliveries outstanding for a route — what a bare `ack` with no
 * token could be referring to.
 */
function outstandingAlertDeliveries(db: DbClient, routeId: string, now: Date) {
  return db
    .select()
    .from(notificationDeliveries)
    .where(
      and(
        eq(notificationDeliveries.routeId, routeId),
        eq(notificationDeliveries.kind, 'alert'),
        isNull(notificationDeliveries.consumedAt),
        gt(notificationDeliveries.expiresAt, now),
      ),
    )
    .all();
}

/**
 * Build the real receive function for a transport.
 *
 * A transport with no `receive` is unidirectional — that is not an error, it
 * just means replies cannot arrive, which the route's `can_ack` already
 * records.
 */
export function makeReceiver(db: DbClient) {
  return async (transportModuleId: string, cursor: string | null) => {
    const module = db.select().from(modules).where(eq(modules.id, transportModuleId)).get();
    if (!module) return null;

    try {
      const { logger } = createCapturingLogger();
      const capabilities = await loadCapabilityFunctions(transportModuleId, db, logger);
      const notification = (capabilities as Record<string, unknown>).notification as
        | NotificationCapability
        | undefined;
      if (!notification?.receive) return null;
      return await notification.receive(cursor);
    } catch {
      // Unreachable transport: the transport's own health check reports it.
      return null;
    }
  };
}
