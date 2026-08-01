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
import { findLiveDeliveriesByPrefix, normaliseToken } from './tokens';

/**
 * v1 grammar: a token acknowledges. `snooze` and `resolve` verbs are deferred —
 * ack is what an operator does at 3am, and every extra verb is another thing to
 * mistype under stress.
 *
 * Deliberately forgiving about everything EXCEPT what the message means. An
 * earlier cut accepted `<token> ack` but not `ack <token>`, so an operator who
 * read "reply BPRJEH" and typed the natural "ack BPRJEH" was refused — the verb
 * was parsed as the token, failed the length check, and the reply was rejected.
 * That is a real page going unacknowledged over word order, so:
 *
 *   - the ack verb may come BEFORE the token, AFTER it, or not at all
 *   - case never matters, for the verb or the token
 *   - the token may be shortened to any unambiguous prefix (see below)
 *
 * `token` here is a CANDIDATE, not necessarily a whole token: resolution
 * against what is actually outstanding happens in `interpretInbound`, because
 * only the database knows which prefixes are unique right now.
 *
 * A bare ack with no token at all is accepted when the sender has exactly one
 * outstanding delivery, since a token adds nothing when there is no ambiguity.
 */
export type InboundIntent =
  | { kind: 'ack'; token: string }
  | { kind: 'bare_ack' }
  | { kind: 'unrecognised' };

const ACK_VERB = /^(ack|ok|k|👍)$/iu;
/**
 * One to six characters of the token alphabet. Not anchored to the full
 * length: a prefix is legal input, and whether it identifies something is a
 * question for the delivery table, not for a regex.
 */
const TOKEN_SHAPE = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{1,6}$/;

export function parseInbound(body: string): InboundIntent {
  const words = body.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { kind: 'unrecognised' };

  // Strip ack synonyms wherever they appear. What remains must be the token,
  // or nothing at all.
  const remainder = words.filter((word) => !ACK_VERB.test(word));
  if (remainder.length === 0) return { kind: 'bare_ack' };

  // More than one non-verb word is not a token with politeness around it, it
  // is a sentence — and a sentence may be a request celilo does not implement.
  // Guessing at it risks acknowledging an alert the operator meant to escalate:
  // an earlier cut let `<token> resolve` silently ACK, so the operator believed
  // they had cleared an alert that was still firing. Doing nothing and saying
  // so is strictly better than doing the wrong thing quietly.
  if (remainder.length > 1) return { kind: 'unrecognised' };

  const token = normaliseToken(remainder[0]);
  if (!TOKEN_SHAPE.test(token)) return { kind: 'unrecognised' };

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

  // A prefix is resolved against what is LIVE right now, so how much of the
  // token an operator must type depends on what is actually outstanding — one
  // alert, one character. Matching is deliberately global rather than scoped to
  // this route: it keeps `wrong_sender` a distinguishable answer below, and a
  // globally-unique prefix is a stricter bar than a per-route one.
  const matches = findLiveDeliveriesByPrefix(db, intent.token, context.now);
  if (matches.length === 0) return { action: 'rejected', reason: 'unknown_token' };

  // Ambiguous is its own answer, never a guess. Taking the first match would
  // acknowledge an alert the operator did not name.
  if (matches.length > 1) return { action: 'rejected', reason: 'ambiguous' };

  const delivery = matches[0];

  // Factor two: a valid token replayed from a different number is refused.
  if (delivery.routeId !== route.id) return { action: 'rejected', reason: 'wrong_sender' };

  return { action: 'ack', delivery, route };
}
