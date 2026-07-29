import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DbClient } from '../../db/client';
import { type NotificationDelivery, modules, people, routes } from '../../db/schema';
import { setupTestDatabase } from '../../test-utils/setup-test-db';
import { interpretInbound, parseInbound } from './inbound';
import { mintDelivery } from './tokens';

const NOW = new Date('2026-07-28T03:00:00Z');
const TTL_MS = 24 * 60 * 60_000;

const PETER = '+15550001';
const WIFE = '+15550002';
const STRANGER = '+15559999';

describe('parseInbound', () => {
  test.each(['ack', 'ACK', 'ok', 'K', '  ack  ', '👍'])('%p is a bare ack', (body) => {
    expect(parseInbound(body)).toEqual({ kind: 'bare_ack' });
  });

  test('a bare token acknowledges', () => {
    expect(parseInbound('K7QM2X')).toEqual({ kind: 'ack', token: 'K7QM2X' });
  });

  test('a token typed in lower case still parses', () => {
    expect(parseInbound('k7qm2x')).toEqual({ kind: 'ack', token: 'K7QM2X' });
  });

  // The verb is optional in v1 — people will type it anyway.
  test('a trailing verb is accepted and ignored', () => {
    expect(parseInbound('K7QM2X ack')).toEqual({ kind: 'ack', token: 'K7QM2X' });
  });

  test.each(['', '   ', 'what is going on', 'K7QM', 'K7QM2XY'])('%p is unrecognised', (body) => {
    expect(parseInbound(body)).toEqual({ kind: 'unrecognised' });
  });
});

describe('interpretInbound', () => {
  let dir: string;
  let db: DbClient;

  const outstanding: NotificationDelivery[] = [];
  const context = (senderAddress: string, body: string) => ({
    senderAddress,
    body,
    now: NOW,
    outstandingForRoute: (routeId: string) => outstanding.filter((d) => d.routeId === routeId),
  });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'inbound-'));
    const dbPath = join(dir, 'celilo.db');
    process.env.CELILO_DB_PATH = dbPath;
    db = await setupTestDatabase(dbPath);
    outstanding.length = 0;

    db.insert(modules)
      .values({
        id: 'signal',
        name: 'Signal',
        version: '1.0.0',
        manifestData: {},
        sourcePath: '/tmp/signal',
      })
      .run();
    db.insert(people).values({ id: 'p1', name: 'peter', timezone: 'UTC' }).run();
    db.insert(people).values({ id: 'p2', name: 'wife', timezone: 'UTC' }).run();
    db.insert(routes)
      .values({ id: 'r-peter', personId: 'p1', transportModuleId: 'signal', address: PETER })
      .run();
    db.insert(routes)
      .values({ id: 'r-wife', personId: 'p2', transportModuleId: 'signal', address: WIFE })
      .run();
  });

  afterEach(() => {
    db.$client.close();
    process.env.CELILO_DB_PATH = undefined;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  const mintFor = (routeId: string, targetId = 'alert-1') =>
    mintDelivery(db, { kind: 'alert', targetId, routeId, now: NOW, ttlMs: TTL_MS });

  test('a valid token from the right sender acknowledges', () => {
    const delivery = mintFor('r-peter');
    const outcome = interpretInbound(db, context(PETER, delivery.token));
    expect(outcome).toMatchObject({ action: 'ack' });
    expect(outcome.action === 'ack' && outcome.route.id).toBe('r-peter');
  });

  // Factor two. A token glimpsed over a shoulder is useless from another phone.
  test('a valid token from the WRONG sender is refused', () => {
    const delivery = mintFor('r-peter');
    expect(interpretInbound(db, context(WIFE, delivery.token))).toEqual({
      action: 'rejected',
      reason: 'wrong_sender',
    });
  });

  // Silence, not a reply — a reply confirms the number is live and that this
  // is a celilo instance.
  test('a message from an unknown number is ignored, not answered', () => {
    const delivery = mintFor('r-peter');
    expect(interpretInbound(db, context(STRANGER, delivery.token))).toEqual({
      action: 'ignored',
      reason: 'unknown_sender',
    });
  });

  test('an unknown token from a known sender is rejected', () => {
    expect(interpretInbound(db, context(PETER, 'ZZZZZZ'))).toEqual({
      action: 'rejected',
      reason: 'unknown_token',
    });
  });

  test('an expired token is rejected', () => {
    const delivery = mintFor('r-peter');
    const late = { ...context(PETER, delivery.token), now: new Date(NOW.getTime() + TTL_MS + 1) };
    expect(interpretInbound(db, late)).toEqual({ action: 'rejected', reason: 'unknown_token' });
  });

  test('gibberish from a known sender is rejected as unrecognised', () => {
    expect(interpretInbound(db, context(PETER, 'what is going on'))).toEqual({
      action: 'rejected',
      reason: 'unrecognised',
    });
  });

  describe('bare ack', () => {
    test('works when exactly one delivery is outstanding', () => {
      outstanding.push(mintFor('r-peter'));
      const outcome = interpretInbound(db, context(PETER, 'ack'));
      expect(outcome).toMatchObject({ action: 'ack' });
    });

    // Guessing which alert they meant would ack the wrong one.
    test('is refused as ambiguous when several are outstanding', () => {
      outstanding.push(mintFor('r-peter', 'alert-1'));
      outstanding.push(mintFor('r-peter', 'alert-2'));
      expect(interpretInbound(db, context(PETER, 'ack'))).toEqual({
        action: 'rejected',
        reason: 'ambiguous',
      });
    });

    test('is refused when nothing is outstanding', () => {
      expect(interpretInbound(db, context(PETER, 'ack'))).toEqual({
        action: 'rejected',
        reason: 'unknown_token',
      });
    });

    // Another person's outstanding page is not this person's to ack blindly.
    test('only considers the sender own outstanding deliveries', () => {
      outstanding.push(mintFor('r-wife'));
      expect(interpretInbound(db, context(PETER, 'ack'))).toEqual({
        action: 'rejected',
        reason: 'unknown_token',
      });
    });
  });
});

/**
 * An earlier cut ignored any verb after the token, so `<token> resolve`
 * silently ACKNOWLEDGED — the operator believes they cleared the alert while it
 * is still firing. Raised in review of #420.
 */
describe('reply verbs', () => {
  test('a bare token acknowledges', () => {
    expect(parseInbound('K7QM2X')).toEqual({ kind: 'ack', token: 'K7QM2X' });
  });

  test('an explicit ack synonym acknowledges', () => {
    for (const verb of ['ack', 'ok', 'k', '👍']) {
      expect(parseInbound(`K7QM2X ${verb}`)).toEqual({ kind: 'ack', token: 'K7QM2X' });
    }
  });

  // Doing nothing and saying so beats doing the wrong thing quietly.
  test('resolve is REJECTED rather than treated as an ack', () => {
    expect(parseInbound('K7QM2X resolve')).toEqual({ kind: 'unrecognised' });
  });

  test('silence is REJECTED rather than treated as an ack', () => {
    expect(parseInbound('K7QM2X silence 2h')).toEqual({ kind: 'unrecognised' });
  });

  test('a typo after the token is rejected, not guessed at', () => {
    expect(parseInbound('K7QM2X akc')).toEqual({ kind: 'unrecognised' });
  });
});
