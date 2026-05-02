import { openBus, type Bus } from './bus';
import type {
  AnyEventRegistry,
  EventTypeOf,
  PayloadOf,
  ReplyOf,
} from './registry';
import type { BusEvent } from './types';

type AnyRegistry = AnyEventRegistry;

/**
 * The contract a defineHandler module exports. Handler scripts call
 * .run(eventId) at the bottom of the file under `if (import.meta.main)`.
 */
export interface HandlerEntrypoint {
  run(eventId: number): Promise<void>;
}

interface DefineHandlerOptions {
  /** Override the bus path. Defaults to env EVENT_BUS_DB. */
  dbPath?: string;
  /**
   * If true (default), call process.exit after run() completes. Set
   * false in tests so the process stays alive.
   */
  exitAfter?: boolean;
}

/**
 * Wrap a user function so it can be the body of a handler script. The
 * dispatcher invokes the script with `<event_id>` as argv[2]; the
 * script's bottom-of-file boilerplate calls `.run(Number(process.argv[2]))`.
 *
 * Inside .run():
 *   1. Open the bus (db path from EVENT_BUS_DB or opts.dbPath).
 *   2. Resolve which subscriber's delivery this is (from SUBSCRIBER_ID
 *      env, falling back to the most-recent running delivery).
 *   3. Fetch + validate the event.
 *   4. Call `fn` with the typed event.
 *   5. markSucceeded on success, markFailed on throw, then exit.
 *
 * Linked handlers always go through this — they don't talk to the bus
 * via stdout/exit codes.
 *
 * Typical usage:
 *
 *     // smoke-handler.ts
 *     import { defineHandler } from '@celilo/event-bus/handler';
 *     import { events } from '../events.ts';
 *
 *     const handler = defineHandler(events, 'deploy.completed.lunacycle',
 *       async (event) => {
 *         await runSmoke(event.payload.version);
 *       });
 *
 *     if (import.meta.main) await handler.run(Number(process.argv[2]));
 */
export function defineHandler<R extends AnyRegistry, T extends EventTypeOf<R>>(
  registry: R,
  type: T,
  fn: (event: BusEvent<T, PayloadOf<R, T>>) => void | Promise<void>,
  options: DefineHandlerOptions = {},
): HandlerEntrypoint {
  return makeEntrypoint(registry, options, async (bus, eventId) => {
    const subscriberId = resolveSubscriberId(bus, eventId);
    const event = bus.getEvent(eventId);
    if (!event) throw new Error(`event-bus: event ${eventId} not found`);
    if (event.type !== type) {
      throw new Error(
        `event-bus: handler registered for "${type}" but received event of type "${event.type}"`,
      );
    }
    const schema = registry.payloadSchema(event.type);
    if (schema) schema.parse(event.payload);
    await fn(event as BusEvent<T, PayloadOf<R, T>>);
    bus.markSucceeded({ eventId, subscriberId });
  });
}

/**
 * Like defineHandler but for query/reply: the user function returns
 * the reply payload (or null/undefined to decline). The reply is
 * emitted via bus.reply(...) and the delivery is marked succeeded.
 */
export function defineQueryHandler<
  R extends AnyRegistry,
  T extends EventTypeOf<R>,
>(
  registry: R,
  type: T,
  fn: (
    event: BusEvent<T, PayloadOf<R, T>>,
  ) => ReplyOf<R, T> | null | undefined | Promise<ReplyOf<R, T> | null | undefined>,
  options: DefineHandlerOptions = {},
): HandlerEntrypoint {
  return makeEntrypoint(registry, options, async (bus, eventId) => {
    const subscriberId = resolveSubscriberId(bus, eventId);
    const event = bus.getEvent(eventId);
    if (!event) throw new Error(`event-bus: event ${eventId} not found`);
    if (event.type !== type) {
      throw new Error(
        `event-bus: query handler registered for "${type}" but received event of type "${event.type}"`,
      );
    }
    const schema = registry.payloadSchema(event.type);
    if (schema) schema.parse(event.payload);
    const reply = await fn(event as BusEvent<T, PayloadOf<R, T>>);
    if (reply !== null && reply !== undefined) {
      bus.reply(event as BusEvent<EventTypeOf<R>>, reply as ReplyOf<R, EventTypeOf<R>>);
    }
    bus.markSucceeded({ eventId, subscriberId });
  });
}

/**
 * Find which subscriber row this delivery belongs to. The dispatcher
 * sets SUBSCRIBER_ID when spawning; we read that. Fallback to the
 * most-recent running delivery for the event (in case the env wasn't
 * set, e.g. someone invoked the handler script manually).
 */
function resolveSubscriberId(bus: Bus, eventId: number): number {
  if (process.env.SUBSCRIBER_ID) {
    const id = Number(process.env.SUBSCRIBER_ID);
    if (Number.isFinite(id)) return id;
  }
  const row = bus.db
    .query<{ subscriber_id: number }, [number]>(
      `SELECT subscriber_id FROM deliveries
        WHERE event_id = ? AND status = 'running'
        ORDER BY started_at DESC LIMIT 1`,
    )
    .get(eventId);
  if (!row) {
    throw new Error(
      `event-bus: no running delivery for event ${eventId} — set SUBSCRIBER_ID or run via dispatcher`,
    );
  }
  return row.subscriber_id;
}

function makeEntrypoint<R extends AnyRegistry>(
  registry: R,
  options: DefineHandlerOptions,
  body: (bus: Bus, eventId: number) => Promise<void>,
): HandlerEntrypoint {
  return {
    async run(eventId: number) {
      const dbPath = options.dbPath ?? process.env.EVENT_BUS_DB;
      if (!dbPath) {
        throw new Error(
          'event-bus: EVENT_BUS_DB env var not set and dbPath not provided to defineHandler',
        );
      }
      const bus = openBus({ dbPath, events: registry });
      let exitCode = 0;
      try {
        await body(bus, eventId);
      } catch (err) {
        try {
          const row = bus.db
            .query<{ subscriber_id: number }, [number]>(
              `SELECT subscriber_id FROM deliveries
                WHERE event_id = ? AND status = 'running'
                ORDER BY started_at DESC LIMIT 1`,
            )
            .get(eventId);
          if (row) {
            bus.markFailed({ eventId, subscriberId: row.subscriber_id }, err);
          }
        } catch {
          /* swallow secondary failure */
        }
        console.error(`event-bus: handler error on event ${eventId}:`, err);
        exitCode = 1;
      } finally {
        bus.close();
      }
      if (options.exitAfter !== false) {
        process.exit(exitCode);
      }
    },
  };
}
