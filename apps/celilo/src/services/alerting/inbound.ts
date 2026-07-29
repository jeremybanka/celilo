/**
 * Inbound replies — turning a message from a phone into an acknowledgement.
 *
 * Authentication is two factors, both cheap:
 *
 *   1. the token must be valid, unexpired, and unconsumed
 *   2. the SENDER must be the address that token was issued to
 *
 * Either alone is insufficient. A token seen over someone's shoulder is
 * useless from another number; a known number is useless without a live token.
 *
 * A message from an address matching no route is discarded and logged WITHOUT
 * a reply. Replying would confirm the number is live and that this is a celilo
 * instance, which is free reconnaissance for anyone probing.
 */

import { eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client';
import { type NotificationDelivery, type Route, routes } from '../../db/schema';
import { findLiveDelivery, normaliseToken } from './tokens';

/**
 * v1 grammar: a bare token acknowledges. `snooze` and `resolve` verbs are
 * deferred — ack is what an operator does at 3am, and every extra verb is
 * another thing to mistype under stress.
 *
 * A bare `ack` with no token is accepted when the sender has exactly one
 * outstanding delivery, since the token adds nothing when there is no ambiguity.
 */
export type InboundIntent =
  | { kind: 'ack'; token: string }
  | { kind: 'bare_ack' }
  | { kind: 'unrecognised' };

const ACK_VERB = /^(ack|ok|k|👍)$/iu;
const TOKEN_SHAPE = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{6}$/;

export function parseInbound(body: string): InboundIntent {
  const trimmed = body.trim();
  if (!trimmed) return { kind: 'unrecognised' };

  if (ACK_VERB.test(trimmed)) return { kind: 'bare_ack' };

  const [first, ...rest] = trimmed.split(/\s+/);
  const token = normaliseToken(first);
  if (!TOKEN_SHAPE.test(token)) return { kind: 'unrecognised' };

  // A verb after the token must be an ack synonym or nothing. An earlier cut
  // ignored the verb entirely, which meant `<token> resolve` silently
  // ACKNOWLEDGED — the operator believes they cleared the alert and it is
  // still firing. Doing nothing and saying so is strictly better than doing
  // the wrong thing quietly.
  //
  // `resolve` and `silence` are terminal operations, not reply verbs (design
  // D10): every extra verb is another thing to mistype at 3am.
  if (rest.length > 0 && !ACK_VERB.test(rest.join(' '))) {
    return { kind: 'unrecognised' };
  }

  return { kind: 'ack', token };
}

export type InboundOutcome =
  | { action: 'ack'; delivery: NotificationDelivery; route: Route }
  | { action: 'ignored'; reason: 'unknown_sender' }
  | { action: 'rejected'; reason: 'unknown_token' | 'wrong_sender' | 'ambiguous' | 'unrecognised' };

function routeForAddress(db: DbClient, senderAddress: string): Route | undefined {
  return db.select().from(routes).where(eq(routes.address, senderAddress)).get();
}

export interface InboundContext {
  senderAddress: string;
  body: string;
  now: Date;
  /** Live alert-kind deliveries outstanding for this route, newest first. */
  outstandingForRoute(routeId: string): NotificationDelivery[];
}

/**
 * Decide what an inbound message means.
 *
 * Returns the action to take; the caller performs it. Keeping the decision
 * separate is what lets every rejection path be asserted without a transport.
 */
export function interpretInbound(db: DbClient, context: InboundContext): InboundOutcome {
  const route = routeForAddress(db, context.senderAddress);

  // Unknown sender: drop silently. No reply, by design.
  if (!route) return { action: 'ignored', reason: 'unknown_sender' };

  const intent = parseInbound(context.body);

  if (intent.kind === 'unrecognised') {
    return { action: 'rejected', reason: 'unrecognised' };
  }

  if (intent.kind === 'bare_ack') {
    const outstanding = context.outstandingForRoute(route.id);
    if (outstanding.length === 0) return { action: 'rejected', reason: 'unknown_token' };
    if (outstanding.length > 1) return { action: 'rejected', reason: 'ambiguous' };
    return { action: 'ack', delivery: outstanding[0], route };
  }

  const delivery = findLiveDelivery(db, intent.token, context.now);
  if (!delivery) return { action: 'rejected', reason: 'unknown_token' };

  // Factor two: a valid token replayed from a different number is refused.
  if (delivery.routeId !== route.id) return { action: 'rejected', reason: 'wrong_sender' };

  return { action: 'ack', delivery, route };
}
