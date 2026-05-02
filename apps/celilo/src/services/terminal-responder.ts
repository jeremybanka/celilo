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
import * as p from '@clack/prompts';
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

  // Pattern matches exactly `config.required.<module>.<key>` (4 dot
  // segments). The reply we emit is `config.required.<m>.<k>.reply`
  // (5 segments) — wouldn't match — but `**` would have matched, and
  // we'd recursively try to prompt for our own reply event. The
  // explicit replyFor === null check below is defense in depth in
  // case any responder ever emits a reply with the same shape.
  const watch = bus.watch('config.required.*.*', async (event) => {
    // Reply events carry replyFor; queries don't. Skip anything that
    // looks like a reply, even if it accidentally matches the pattern.
    if (event.replyFor !== null) return;
    if (handled.has(event.id)) return;
    handled.add(event.id);

    const payload = event.payload as ConfigRequiredPayload;
    // Defensive: if the payload is malformed (no module/key), don't
    // render a "undefined.undefined:" prompt — log and skip.
    if (!payload || typeof payload.module !== 'string' || typeof payload.key !== 'string') {
      log.warn(
        `Terminal responder skipped malformed event ${event.type} (id ${event.id}): missing module/key`,
      );
      return;
    }

    const message = payload.description
      ? `${payload.module}.${payload.key} — ${payload.description}:`
      : `${payload.module}.${payload.key}:`;

    let coerced: unknown;

    if (payload.options && payload.options.length > 0) {
      // Multi-select prompt for vars with options[] declared in the
      // manifest. clack's multiselect returns an array of selected
      // values directly — no JSON-typing to coerce.
      const selected = await p.multiselect({
        message,
        options: payload.options.map((opt) => ({
          value: opt.value,
          label: opt.label,
          hint: opt.hint,
        })),
        required: payload.required,
      });
      if (p.isCancel(selected)) {
        // User pressed Ctrl+C. Don't emit a reply — let other
        // responders race, or let the deploy hang until someone else
        // answers (matches the design's "no timeout, observable via
        // celilo events list-pending" semantics).
        log.warn(
          `Terminal responder: cancelled prompt for ${payload.module}.${payload.key}; no reply emitted`,
        );
        return;
      }
      coerced = selected as unknown[];
    } else {
      // Free-text prompt with type-shape validation at submit-time.
      const typeHint = describeTypeHint(payload.type);
      const value = await promptText({
        message: typeHint ? `${message}  (${typeHint})` : message,
        validate: (val) => {
          if (payload.required && (!val || val.trim() === '')) {
            return 'This field is required';
          }
          if (payload.pattern && val) {
            const re = new RegExp(payload.pattern);
            if (!re.test(val)) return `Value must match: ${payload.pattern}`;
          }
          try {
            coerceValue(val, payload.type);
          } catch (err) {
            return err instanceof Error ? err.message : String(err);
          }
        },
      });
      // Already validated above; coerce can't throw here.
      coerced = coerceValue(value, payload.type);
    }

    bus.emitRaw(
      `${event.type}.reply`,
      { value: coerced },
      {
        replyFor: event.id,
        emittedBy: me,
      },
    );
  });

  return {
    close() {
      watch.close();
      bus.close();
    },
  };
}

/**
 * Short hint shown in the prompt for non-string types so the operator
 * isn't guessing what shape we want. Returns null for plain strings —
 * no hint needed.
 */
function describeTypeHint(type: ConfigRequiredPayload['type']): string | null {
  switch (type) {
    case 'string':
      return null;
    case 'integer':
      return 'integer';
    case 'number':
      return 'number';
    case 'boolean':
      return 'true/false/yes/no/y/n/1/0';
    case 'array':
      return 'JSON array, e.g. ["a","b"]';
    case 'object':
      return 'JSON object, e.g. {"k":"v"}';
    default:
      return null;
  }
}

function coerceValue(raw: string | undefined, type: ConfigRequiredPayload['type']): unknown {
  // clack returns undefined when the user cancels (Ctrl+C). Bubble
  // that up as an error so validate sees it and the responder can
  // skip the reply rather than emit a malformed one.
  if (raw === undefined) {
    throw new Error('Cancelled');
  }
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
