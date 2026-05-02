import { Database } from 'bun:sqlite';
import { hostname } from 'node:os';
import { applySchema } from './schema';
import type {
  AnyEventRegistry,
  EventRegistry,
  EventTypeOf,
  PayloadOf,
  ReplyOf,
} from './registry';
import { compilePattern, type CompiledPattern, matchPattern } from './pattern';
import { encodePayload, decodePayload, serializeError } from './serialize';
import type {
  BusEvent,
  BusHealth,
  Delivery,
  DeliveryStatus,
  DispatcherOptions,
  EmitOptions,
  QueryOptions,
  RetentionOptions,
  SubscribeOptions,
  Subscriber,
} from './types';

type AnyRegistry = AnyEventRegistry;

export interface OpenBusOptions<R extends AnyRegistry> {
  dbPath: string;
  events: R;
  retention?: RetentionOptions;
  dispatcherId?: string;
}

interface WatchEntry {
  id: number;
  compiled: CompiledPattern;
  callback: (event: BusEvent) => void | Promise<void>;
}

interface OnEventEntry {
  callback: (event: BusEvent) => void | Promise<void>;
}

const DEFAULT_RETENTION: Required<RetentionOptions> = {
  eventsRetentionDays: 30,
  failedRetentionDays: 90,
};

export const BUS_VERSION = '0.1.0';

/**
 * The Bus is the entry point for everything. Holds the database
 * handle, the event registry, and runtime-only state (transient
 * watches, in-process subscriber callbacks). Methods are split across
 * module files via mixin-style imports to keep this file from getting
 * unwieldy.
 */
export class Bus<R extends AnyRegistry = AnyRegistry> {
  readonly db: Database;
  readonly registry: R;
  readonly retention: Required<RetentionOptions>;
  readonly dispatcherId: string;

  /** Transient in-process watchers, fired synchronously after every emit. */
  readonly watches = new Map<number, WatchEntry>();
  private nextWatchId = 1;

  /** In-process callbacks registered against persistent subscriber rows. */
  readonly onEventHandlers = new Map<string, OnEventEntry>();

  /** Set when runDispatcher is active so close() can stop it cleanly. */
  dispatcherRunning = false;
  dispatcherStop: (() => void) | null = null;

  constructor(opts: OpenBusOptions<R>) {
    this.db = new Database(opts.dbPath);
    applySchema(this.db);
    this.registry = opts.events;
    this.retention = { ...DEFAULT_RETENTION, ...(opts.retention ?? {}) };
    this.dispatcherId = opts.dispatcherId ?? hostname();
  }

  // --- emit -----------------------------------------------------------

  emit<T extends EventTypeOf<R>>(
    type: T,
    payload: PayloadOf<R, T>,
    opts?: EmitOptions,
  ): BusEvent<T, PayloadOf<R, T>> {
    return this.emitRaw(type, payload, opts) as BusEvent<T, PayloadOf<R, T>>;
  }

  /**
   * Emit without compile-time type checking. Used by internal events
   * (`_internal.*`), reply events (`<parent>.reply` validated against
   * the parent's `replies` schema), and the CLI which receives types
   * as strings.
   */
  emitRaw(type: string, payload: unknown, opts?: EmitOptions): BusEvent {
    // Skip validation for:
    //   - internal events (`_internal.*`) — bus-managed
    //   - reply events when their parent declares a `replies` schema
    //     (validated by lookupSchema below)
    //   - empty-registry buses (the CLI / operator path) — there's
    //     nothing to validate against
    const hasSchemas = Object.keys(this.registry.defs).length > 0;
    if (hasSchemas && !type.startsWith('_internal.')) {
      const schema = this.lookupSchema(type);
      if (!schema) {
        throw new Error(`event-bus: event type "${type}" is not registered`);
      }
      schema.parse(payload);
    }

    const now = Date.now();
    const encoded = encodePayload(payload);

    const dedupKey = opts?.dedupKey ?? null;
    if (dedupKey) {
      const existing = this.db
        .query<{ id: number }, [string]>(
          'SELECT id FROM events WHERE dedup_key = ? LIMIT 1',
        )
        .get(dedupKey);
      if (existing) {
        return this.getEvent(existing.id) as BusEvent;
      }
    }

    const result = this.db.run(
      `INSERT INTO events (type, payload, emitted_at, emitted_by, dedup_key, reply_to, reply_for)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        type,
        encoded,
        now,
        opts?.emittedBy ?? null,
        dedupKey,
        opts?.replyTo ?? null,
        opts?.replyFor ?? null,
      ],
    );
    const id = Number(result.lastInsertRowid);

    this.materializeDeliveries(id, type);

    const event = this.getEvent(id) as BusEvent;
    this.fireWatches(event);
    return event;
  }

  /**
   * Resolve the schema for an event type. Direct match wins; otherwise,
   * a `<parent>.reply` event is validated against the parent's `replies`
   * schema if declared.
   */
  private lookupSchema(type: string) {
    const direct = this.registry.payloadSchema(type);
    if (direct) return direct;
    if (type.endsWith('.reply')) {
      return this.registry.replySchema(type.slice(0, -'.reply'.length));
    }
    return undefined;
  }

  private materializeDeliveries(eventId: number, type: string): void {
    // SQL pre-filter: subscribers whose like_pattern matches the type.
    // Then JS post-filter to enforce single-segment glob semantics.
    const candidates = this.db
      .query<
        { id: number; pattern: string; like_pattern: string; segment_count: number },
        [string]
      >(
        `SELECT id, pattern, like_pattern, segment_count FROM subscribers WHERE ? LIKE like_pattern`,
      )
      .all(type);

    if (candidates.length === 0) return;

    const typeSegments = type.split('.').length;
    const insert = this.db.prepare(
      `INSERT INTO deliveries (event_id, subscriber_id, status, attempts, next_attempt_at)
       VALUES (?, ?, 'pending', 0, ?)`,
    );
    const now = Date.now();
    for (const c of candidates) {
      // segment_count: -1 means pattern has `**`, accept any length.
      if (c.segment_count !== -1 && c.segment_count !== typeSegments) continue;
      // Final precise check via compiled regex.
      const compiled = compilePattern(c.pattern);
      if (!matchPattern(compiled, type)) continue;
      insert.run(eventId, c.id, now);
    }
  }

  // --- subscribers ----------------------------------------------------

  subscribe(opts: SubscribeOptions): Subscriber {
    const compiled = compilePattern(opts.pattern);
    const now = Date.now();
    const existing = this.db
      .query<{ id: number }, [string]>('SELECT id FROM subscribers WHERE name = ? LIMIT 1')
      .get(opts.name);

    if (existing) {
      this.db.run(
        `UPDATE subscribers
           SET pattern = ?, like_pattern = ?, segment_count = ?, handler = ?,
               max_attempts = ?, timeout_ms = ?, registered_at = ?, registered_by = ?
         WHERE id = ?`,
        [
          opts.pattern,
          compiled.likePattern,
          compiled.segmentCount,
          opts.handler,
          opts.maxAttempts ?? 3,
          opts.timeoutMs ?? 60_000,
          now,
          opts.registeredBy ?? null,
          existing.id,
        ],
      );
      return this.getSubscriber(existing.id)!;
    }

    const result = this.db.run(
      `INSERT INTO subscribers
         (name, pattern, like_pattern, segment_count, handler, max_attempts, timeout_ms, registered_at, registered_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        opts.name,
        opts.pattern,
        compiled.likePattern,
        compiled.segmentCount,
        opts.handler,
        opts.maxAttempts ?? 3,
        opts.timeoutMs ?? 60_000,
        now,
        opts.registeredBy ?? null,
      ],
    );
    return this.getSubscriber(Number(result.lastInsertRowid))!;
  }

  unsubscribe(name: string): void {
    this.db.run('DELETE FROM subscribers WHERE name = ?', [name]);
    this.onEventHandlers.delete(name);
  }

  /**
   * Register an in-process callback for an existing persistent
   * subscriber row. The dispatcher prefers this over spawning the
   * subscriber's `handler` command when the bus is in-process.
   */
  onEvent<TPayload = unknown>(
    name: string,
    callback: (event: BusEvent<string, TPayload>) => void | Promise<void>,
  ): void {
    const sub = this.db
      .query<{ id: number }, [string]>('SELECT id FROM subscribers WHERE name = ? LIMIT 1')
      .get(name);
    if (!sub) {
      throw new Error(`event-bus: no subscriber named "${name}" — call subscribe() first`);
    }
    this.onEventHandlers.set(name, {
      callback: callback as (event: BusEvent) => void | Promise<void>,
    });
  }

  // --- watches (transient in-process) ---------------------------------

  watch(
    pattern: string,
    callback: (event: BusEvent) => void | Promise<void>,
  ): { close: () => void } {
    const id = this.nextWatchId++;
    this.watches.set(id, { id, compiled: compilePattern(pattern), callback });
    return {
      close: () => {
        this.watches.delete(id);
      },
    };
  }

  private fireWatches(event: BusEvent): void {
    if (this.watches.size === 0) return;
    for (const w of this.watches.values()) {
      if (matchPattern(w.compiled, event.type)) {
        // Fire-and-forget: watch handlers run async and shouldn't block emit.
        // Errors in watch handlers must not poison the emitter.
        Promise.resolve()
          .then(() => w.callback(event))
          .catch((err) => {
            console.error(`event-bus: watch handler threw on ${event.type}:`, err);
          });
      }
    }
  }

  // --- query / reply --------------------------------------------------

  async query<T extends EventTypeOf<R>>(
    type: T,
    payload: PayloadOf<R, T>,
    opts?: QueryOptions,
  ): Promise<BusEvent<string, ReplyOf<R, T>>[]> {
    const replyTo = crypto.randomUUID();
    const timeoutMs = opts?.timeoutMs ?? 5_000;
    const expect = opts?.expect ?? 'first';

    const replies: BusEvent[] = [];
    let resolve!: (value: BusEvent[]) => void;
    const done = new Promise<BusEvent[]>((r) => {
      resolve = r;
    });

    const expectedCount =
      expect === 'first'
        ? 1
        : expect === 'all'
          ? Infinity
          : expect.count;

    const watch = this.watch(`**`, (event) => {
      if (event.replyFor !== queryEventId) return;
      replies.push(event);
      if (replies.length >= expectedCount) resolve(replies);
    });

    const queryEvent = this.emitRaw(type, payload, {
      ...opts,
      replyTo,
    });
    const queryEventId = queryEvent.id;

    const timer = setTimeout(() => resolve(replies), timeoutMs);
    const result = await done;
    clearTimeout(timer);
    watch.close();
    return result as BusEvent<string, ReplyOf<R, T>>[];
  }

  /**
   * Emit a reply to an earlier query event. The library auto-fills
   * `replyFor` from the original event's id; the caller supplies the
   * reply payload (validated against the registry's `replies` schema
   * for the original event type).
   */
  reply<TQueryType extends EventTypeOf<R>>(
    queryEvent: BusEvent<TQueryType>,
    replyPayload: ReplyOf<R, TQueryType>,
  ): BusEvent {
    const replySchema = this.registry.replySchema(queryEvent.type);
    if (replySchema) replySchema.parse(replyPayload);
    return this.emitRaw(`${queryEvent.type}.reply`, replyPayload, {
      replyFor: queryEvent.id,
    });
  }

  // --- delivery state writes (called by handlers / dispatcher) -------

  markSucceeded(deliveryId: { eventId: number; subscriberId: number }): void {
    const now = Date.now();
    this.db.run(
      `UPDATE deliveries
         SET status = 'succeeded', finished_at = ?, last_error = NULL
       WHERE event_id = ? AND subscriber_id = ?`,
      [now, deliveryId.eventId, deliveryId.subscriberId],
    );
  }

  markFailed(
    deliveryId: { eventId: number; subscriberId: number },
    error: unknown,
    opts?: { retryAfter?: number; abandoned?: boolean },
  ): void {
    const now = Date.now();
    const errStr = serializeError(error);
    if (opts?.abandoned) {
      this.db.run(
        `UPDATE deliveries
           SET status = 'abandoned', finished_at = ?, last_error = ?, next_attempt_at = NULL
         WHERE event_id = ? AND subscriber_id = ?`,
        [now, errStr, deliveryId.eventId, deliveryId.subscriberId],
      );
      return;
    }
    if (typeof opts?.retryAfter === 'number') {
      this.db.run(
        `UPDATE deliveries
           SET status = 'pending', last_error = ?, next_attempt_at = ?, started_at = NULL
         WHERE event_id = ? AND subscriber_id = ?`,
        [errStr, opts.retryAfter, deliveryId.eventId, deliveryId.subscriberId],
      );
      return;
    }
    this.db.run(
      `UPDATE deliveries
         SET status = 'failed', finished_at = ?, last_error = ?
       WHERE event_id = ? AND subscriber_id = ?`,
      [now, errStr, deliveryId.eventId, deliveryId.subscriberId],
    );
  }

  // --- reads ----------------------------------------------------------

  getEvent(id: number): BusEvent | null {
    const row = this.db
      .query<EventRow, [number]>('SELECT * FROM events WHERE id = ?')
      .get(id);
    return row ? rowToEvent(row) : null;
  }

  getSubscriber(id: number): Subscriber | null {
    const row = this.db
      .query<SubscriberRow, [number]>('SELECT * FROM subscribers WHERE id = ?')
      .get(id);
    return row ? rowToSubscriber(row) : null;
  }

  getSubscriberByName(name: string): Subscriber | null {
    const row = this.db
      .query<SubscriberRow, [string]>('SELECT * FROM subscribers WHERE name = ?')
      .get(name);
    return row ? rowToSubscriber(row) : null;
  }

  getDelivery(eventId: number, subscriberId: number): Delivery | null {
    const row = this.db
      .query<DeliveryRow, [number, number]>(
        'SELECT * FROM deliveries WHERE event_id = ? AND subscriber_id = ?',
      )
      .get(eventId, subscriberId);
    return row ? rowToDelivery(row) : null;
  }

  recentEvents(opts?: { limit?: number; type?: string }): BusEvent[] {
    const limit = opts?.limit ?? 50;
    const rows = opts?.type
      ? this.db
          .query<EventRow, [string, number]>(
            'SELECT * FROM events WHERE type = ? ORDER BY id DESC LIMIT ?',
          )
          .all(opts.type, limit)
      : this.db
          .query<EventRow, [number]>(
            'SELECT * FROM events ORDER BY id DESC LIMIT ?',
          )
          .all(limit);
    return rows.map(rowToEvent);
  }

  pendingDeliveries(opts?: { subscriber?: string; limit?: number }): Delivery[] {
    const limit = opts?.limit ?? 100;
    if (opts?.subscriber) {
      const rows = this.db
        .query<DeliveryRow, [string, number]>(
          `SELECT d.* FROM deliveries d
             JOIN subscribers s ON s.id = d.subscriber_id
            WHERE d.status = 'pending' AND s.name = ?
            ORDER BY d.next_attempt_at ASC LIMIT ?`,
        )
        .all(opts.subscriber, limit);
      return rows.map(rowToDelivery);
    }
    const rows = this.db
      .query<DeliveryRow, [number]>(
        `SELECT * FROM deliveries WHERE status = 'pending' ORDER BY next_attempt_at ASC LIMIT ?`,
      )
      .all(limit);
    return rows.map(rowToDelivery);
  }

  failedDeliveries(opts?: { limit?: number }): Delivery[] {
    const limit = opts?.limit ?? 100;
    const rows = this.db
      .query<DeliveryRow, [number]>(
        `SELECT * FROM deliveries WHERE status IN ('failed','abandoned') ORDER BY finished_at DESC LIMIT ?`,
      )
      .all(limit);
    return rows.map(rowToDelivery);
  }

  health(opts?: { staleHandlerMultiplier?: number }): BusHealth {
    const mult = opts?.staleHandlerMultiplier ?? 2;
    const now = Date.now();
    const hb = this.db
      .query<{ last_heartbeat: number }, []>(
        'SELECT last_heartbeat FROM dispatcher_heartbeat ORDER BY last_heartbeat DESC LIMIT 1',
      )
      .get();
    const stuck = this.db
      .query<{ count: number }, [number]>(
        `SELECT COUNT(*) AS count FROM deliveries d
            JOIN subscribers s ON s.id = d.subscriber_id
          WHERE d.status = 'running'
            AND d.started_at < ?`,
      )
      .get(now - 60_000 * mult) ?? { count: 0 };
    const oldest = this.db
      .query<{ next_attempt_at: number | null }, []>(
        `SELECT MIN(next_attempt_at) AS next_attempt_at FROM deliveries WHERE status = 'pending'`,
      )
      .get();

    let status: BusHealth['status'] = 'healthy';
    let lastHeartbeatAgeMs: number | null = null;
    if (!hb) {
      status = 'no_dispatcher';
    } else {
      lastHeartbeatAgeMs = now - hb.last_heartbeat;
      // 30s of no heartbeat with stuck rows is "stuck"; just no heartbeat
      // is "no_dispatcher" (e.g. the daemon is down right now).
      if (lastHeartbeatAgeMs > 30_000 && stuck.count > 0) status = 'stuck';
      else if (lastHeartbeatAgeMs > 30_000) status = 'no_dispatcher';
      else if (stuck.count > 0) status = 'recovering';
    }

    return {
      status,
      lastHeartbeatAgeMs,
      stuckRunningCount: stuck.count,
      oldestPendingAgeMs:
        oldest?.next_attempt_at != null ? now - oldest.next_attempt_at : null,
    };
  }

  close(): void {
    if (this.dispatcherStop) {
      this.dispatcherStop();
      this.dispatcherStop = null;
    }
    this.watches.clear();
    this.onEventHandlers.clear();
    this.db.close();
  }
}

export function openBus<R extends AnyRegistry>(opts: OpenBusOptions<R>): Bus<R> {
  return new Bus(opts);
}

// --- row helpers ------------------------------------------------------

interface EventRow {
  id: number;
  type: string;
  payload: string | null;
  emitted_at: number;
  emitted_by: string | null;
  dedup_key: string | null;
  reply_to: string | null;
  reply_for: number | null;
}

interface SubscriberRow {
  id: number;
  name: string;
  pattern: string;
  like_pattern: string;
  segment_count: number;
  handler: string;
  max_attempts: number;
  timeout_ms: number;
  registered_at: number;
  registered_by: string | null;
}

interface DeliveryRow {
  event_id: number;
  subscriber_id: number;
  status: DeliveryStatus;
  attempts: number;
  next_attempt_at: number | null;
  started_at: number | null;
  finished_at: number | null;
  last_error: string | null;
}

function rowToEvent(row: EventRow): BusEvent {
  return {
    id: row.id,
    type: row.type,
    payload: decodePayload(row.payload),
    emittedAt: row.emitted_at,
    emittedBy: row.emitted_by,
    dedupKey: row.dedup_key,
    replyTo: row.reply_to,
    replyFor: row.reply_for,
  };
}

function rowToSubscriber(row: SubscriberRow): Subscriber {
  return {
    id: row.id,
    name: row.name,
    pattern: row.pattern,
    likePattern: row.like_pattern,
    segmentCount: row.segment_count,
    handler: row.handler,
    maxAttempts: row.max_attempts,
    timeoutMs: row.timeout_ms,
    registeredAt: row.registered_at,
    registeredBy: row.registered_by,
  };
}

function rowToDelivery(row: DeliveryRow): Delivery {
  return {
    eventId: row.event_id,
    subscriberId: row.subscriber_id,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    lastError: row.last_error,
  };
}

// re-export DispatcherOptions for the dispatcher module
export type { DispatcherOptions };
