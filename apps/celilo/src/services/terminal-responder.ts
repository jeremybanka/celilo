/**
 * Terminal-responder: when a deploy runs on a TTY, this subscribes
 * to `config.required.*` events and prompts the operator via clack
 * for each one, replying on the bus with the user's input.
 *
 * Just one of several responder shapes — the bus query/reply path is
 * a race, and the terminal is one racer. Other racers (Claude
 * subagent, `celilo events respond` from another shell, autoresponder
 * daemon) compete for the same events; first reply wins.
 *
 * The terminal-responder doesn't try to detect "another responder
 * just won the race while my user was typing." For Stage 1, if the
 * user types after losing, their reply is a stale-reply and the
 * deploy already moved on. The user sees their prompt close and the
 * deploy continues with the winning value (logged by the deploy in
 * its normal output). Race-during-typing detection is a follow-up.
 */

import { hostname } from 'node:os';
import { type Bus, openBus } from '@celilo/event-bus';
import { defineEvents } from '@celilo/event-bus';
import { log, promptText } from '../cli/prompts';
import { getEventBusPath } from '../config/paths';
import type { ConfigRequiredPayload } from './bus-interview';

const NO_SCHEMAS = defineEvents({});

/**
 * Identifies this responder in the bus's `emittedBy` audit field.
 * The deploy's audit log shows "config.required.lunacycle.domain →
 * answered by terminal:hostname" so operators can correlate which
 * shell answered which prompt.
 */
function responderId(): string {
  return `terminal:${hostname()}:${process.pid}`;
}

export interface TerminalResponderHandle {
  /** Stop watching for events. Doesn't cancel any in-flight prompt. */
  close(): void;
}

/**
 * Register a transient subscription on `config.required.*` events.
 * For each event, prompt the operator via clack and reply on the bus.
 *
 * Returns a handle the caller can close() when the deploy completes.
 */
export function startTerminalResponder(): TerminalResponderHandle {
  const bus: Bus = openBus({ dbPath: getEventBusPath(), events: NO_SCHEMAS });
  const me = responderId();

  // Track which queries we've already started a prompt for, so a
  // re-fire (e.g. validation re-emit) doesn't double-prompt.
  const handled = new Set<number>();

  const watch = bus.watch('config.required.**', async (event) => {
    if (handled.has(event.id)) return;
    handled.add(event.id);

    const payload = event.payload as ConfigRequiredPayload;
    try {
      const message = payload.description
        ? `${payload.module}.${payload.key} — ${payload.description}:`
        : `${payload.module}.${payload.key}:`;

      const value = await promptText({
        message,
        validate: (val) => {
          if (payload.required && (!val || val.trim() === '')) {
            return 'This field is required';
          }
          if (payload.pattern && val) {
            const re = new RegExp(payload.pattern);
            if (!re.test(val)) return `Value must match: ${payload.pattern}`;
          }
        },
      });

      // Coerce to the declared type. clack returns string; the
      // responder honors the type contract so the deploy doesn't
      // have to second-guess the reply shape.
      const coerced = coerceValue(value, payload.type);

      bus.emitRaw(
        `${event.type}.reply`,
        { value: coerced },
        {
          replyFor: event.id,
          emittedBy: me,
        },
      );
    } catch (err) {
      // Reply with an error-shaped payload so the deploy can surface
      // it cleanly. The deploy can decide whether to re-emit (for
      // recoverable errors) or fail.
      const message = err instanceof Error ? err.message : String(err);
      log.warn(`Terminal responder error for ${event.type}: ${message}`);
      bus.emitRaw(`${event.type}.reply`, { error: message }, { replyFor: event.id, emittedBy: me });
    }
  });

  return {
    close() {
      watch.close();
      bus.close();
    },
  };
}

function coerceValue(raw: string, type: ConfigRequiredPayload['type']): unknown {
  switch (type) {
    case 'string':
      return raw;
    case 'integer':
    case 'number': {
      const n = Number(raw);
      if (!Number.isFinite(n)) {
        throw new Error(`Expected ${type}, got "${raw}"`);
      }
      return n;
    }
    case 'boolean':
      if (/^(true|yes|y|1)$/i.test(raw.trim())) return true;
      if (/^(false|no|n|0)$/i.test(raw.trim())) return false;
      throw new Error(`Expected boolean, got "${raw}"`);
    case 'array':
    case 'object':
      try {
        return JSON.parse(raw);
      } catch (err) {
        throw new Error(
          `Expected ${type} as JSON, got "${raw}": ${err instanceof Error ? err.message : err}`,
        );
      }
    default:
      return raw;
  }
}
