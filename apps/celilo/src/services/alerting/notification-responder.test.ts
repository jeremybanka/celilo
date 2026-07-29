import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineEvents, openBus } from '@celilo/event-bus';
import type { DbClient } from '../../db/client';
import { type Route, modules } from '../../db/schema';
import { setupTestDatabase } from '../../test-utils/setup-test-db';
import {
  type NotificationResponderHandle,
  startNotificationResponder,
} from './notification-responder';
import { createPerson, createRoute } from './people';

const NO_SCHEMAS = defineEvents({});
const NOW = new Date('2026-07-28T12:00:00Z');

describe('notification responder', () => {
  let dir: string;
  let db: DbClient;
  let busPath: string;
  let route: Route;
  let sent: { address: string; body: string }[];
  let declined: { type: string; reason: string }[];
  let handle: NotificationResponderHandle | undefined;

  function start(hasTty = false, routes?: Route[]) {
    handle = startNotificationResponder({
      db,
      busDbPath: busPath,
      routes: routes ?? [route],
      transportFor: () => ({
        send: async (r) => {
          sent.push({ address: r.address, body: r.body });
          return { messageId: 'm1' };
        },
      }),
      hasTty: () => hasTty,
      now: () => NOW,
      ttlMs: 86_400_000,
      onDeclined: (type, reason) => declined.push({ type, reason }),
    });
    return handle;
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'nresp-'));
    const dbPath = join(dir, 'celilo.db');
    busPath = join(dir, 'events.db');
    process.env.CELILO_DB_PATH = dbPath;
    db = await setupTestDatabase(dbPath);
    sent = [];
    declined = [];

    db.insert(modules)
      .values({
        id: 'signal',
        name: 'Signal',
        version: '0.1.0',
        manifestData: {},
        sourcePath: '/tmp/signal',
      })
      .run();
    const peter = createPerson(db, { name: 'peter', timezone: 'UTC' });
    route = createRoute(db, {
      personId: peter.id,
      transportModuleId: 'signal',
      address: '+15550001',
      canAck: true,
    });
  });

  afterEach(() => {
    handle?.stop();
    handle = undefined;
    db.$client.close();
    process.env.CELILO_DB_PATH = undefined;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  const emit = (type: string, payload: Record<string, unknown>) => {
    const bus = openBus({ dbPath: busPath, events: NO_SCHEMAS });
    try {
      return bus.emitRaw(type, payload, { emittedBy: 'test' }).id;
    } finally {
      bus.close();
    }
  };

  const repliesFor = (eventId: number) => {
    const bus = openBus({ dbPath: busPath, events: NO_SCHEMAS });
    try {
      return bus.db.query('SELECT type, payload FROM events WHERE reply_for = ?').all(eventId) as {
        type: string;
        payload: string;
      }[];
    } finally {
      bus.close();
    }
  };

  test('a non-secret question is delivered to a route', async () => {
    const responder = start();
    emit('config.required.caddy.hostname', { scope: 'caddy', key: 'hostname' });
    await responder.poll();

    expect(sent).toHaveLength(1);
    expect(sent[0].address).toBe('+15550001');
    expect(sent[0].body).toContain('caddy needs: hostname');
    expect(sent[0].body).toMatch(/reply [0-9A-Z]{6} <value>/);
  });

  // THE security property. A secret must never reach a chat, even headlessly.
  test('a secret question is never delivered', async () => {
    const responder = start();
    emit('secret.required.forgejo.admin_token', { scope: 'forgejo', key: 'admin_token' });
    await responder.poll();

    expect(sent).toEqual([]);
    expect(declined[0].type).toBe('secret.required.forgejo.admin_token');
    expect(declined[0].reason).toContain('terminal');
  });

  test('nothing is delivered when a terminal is attached', async () => {
    const responder = start(true);
    emit('config.required.caddy.hostname', { scope: 'caddy', key: 'hostname' });
    await responder.poll();

    expect(sent).toEqual([]);
    expect(declined[0].reason).toContain('terminal responder');
  });

  test('nothing is delivered when no route can receive replies', async () => {
    const responder = start(false, []);
    emit('config.required.caddy.hostname', { scope: 'caddy', key: 'hostname' });
    await responder.poll();

    expect(sent).toEqual([]);
    expect(declined[0].reason).toContain('never be answered');
  });

  // The unification: a reply from a phone unblocks a waiting deploy.
  test('an inbound reply publishes the answer against the waiting question', async () => {
    const responder = start();
    const eventId = emit('config.required.caddy.hostname', { scope: 'caddy', key: 'hostname' });
    await responder.poll();

    const token = /reply ([0-9A-Z]{6})/.exec(sent[0].body)?.[1] as string;
    expect(responder.answer(`${token} www.example.com`)).toBe(true);

    const replies = repliesFor(eventId);
    expect(replies).toHaveLength(1);
    expect(replies[0].type).toBe('config.required.caddy.hostname.reply');
    expect(JSON.parse(replies[0].payload).value).toBe('www.example.com');
  });

  test('an unrelated reply matches nothing and publishes nothing', async () => {
    const responder = start();
    const eventId = emit('config.required.caddy.hostname', { scope: 'caddy', key: 'hostname' });
    await responder.poll();

    expect(responder.answer('ZZZZZZ something')).toBe(false);
    expect(repliesFor(eventId)).toEqual([]);
  });

  // Two questions outstanding must not cross-answer.
  test('each question is answered by its own token', async () => {
    const responder = start();
    const first = emit('config.required.caddy.hostname', { scope: 'caddy', key: 'hostname' });
    await responder.poll();
    const second = emit('config.required.forgejo.domain', { scope: 'forgejo', key: 'domain' });
    await responder.poll();

    expect(sent).toHaveLength(2);
    const secondToken = /reply ([0-9A-Z]{6})/.exec(sent[1].body)?.[1] as string;
    responder.answer(`${secondToken} git.example.com`);

    expect(repliesFor(first)).toEqual([]);
    expect(JSON.parse(repliesFor(second)[0].payload).value).toBe('git.example.com');
  });

  test('a token is single-use — answering twice publishes once', async () => {
    const responder = start();
    const eventId = emit('config.required.caddy.hostname', { scope: 'caddy', key: 'hostname' });
    await responder.poll();

    const token = /reply ([0-9A-Z]{6})/.exec(sent[0].body)?.[1] as string;
    expect(responder.answer(`${token} first`)).toBe(true);
    expect(responder.answer(`${token} second`)).toBe(false);
    expect(repliesFor(eventId)).toHaveLength(1);
  });
});
