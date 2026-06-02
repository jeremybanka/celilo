/**
 * `celilo events <subcommand>` — operator surface for the SQLite event
 * bus. Thin wrappers over `@celilo/event-bus`'s programmatic API. The
 * standalone `event-bus` CLI binary is still available; these commands
 * exist so operators don't have to set EVENT_BUS_DB or remember a
 * second tool.
 *
 * Subcommands:
 *   status               bus.health() as JSON
 *   tail                 recent events
 *   list-subscribers     persistent subscribers
 *   list-pending         pending deliveries
 *   drain                process pending deliveries once
 *   run                  long-running dispatcher (foreground; SIGINT to stop)
 *   emit <type> [json]   emit an event (operator/test path; bypasses schema)
 *   ack <event_id>       mark a running delivery succeeded
 *   fail <event_id>      mark a running delivery failed
 *   repair               crash-recovery sweep without starting the dispatcher
 *   resume               alias for repair (acknowledges halt-on-recovery)
 */

import {
  defineEvents,
  drainOnce,
  openBus,
  recoverFromCrash,
  runDispatcher,
} from '@celilo/event-bus';
import { eq } from 'drizzle-orm';
import { getEventBusPath, shortenPath } from '../../config/paths';
import { getDb } from '../../db/client';
import { modules } from '../../db/schema';
import { createConsoleLogger } from '../../hooks/logger';
import { runNamedHook } from '../../hooks/run-named-hook';
import type { HookName } from '../../hooks/types';
import type { ModuleManifest } from '../../manifest/schema';
import { installDaemon, readInstalledUnit, uninstallDaemon } from '../../services/events-daemon';
import { getArg, hasFlag } from '../parser';
import type { CommandResult } from '../types';

const NO_SCHEMAS = defineEvents({});

function openCliBus() {
  return openBus({ dbPath: getEventBusPath(), events: NO_SCHEMAS });
}

function jsonResult(data: unknown): CommandResult {
  return {
    success: true,
    message: JSON.stringify(data, null, 2),
    data,
  };
}

export async function handleEventsStatus(): Promise<CommandResult> {
  const bus = openCliBus();
  try {
    return jsonResult(bus.health());
  } finally {
    bus.close();
  }
}

/** camelCase → snake_case for every key (payloads are camelCase; hook inputs snake_case). */
function snakeCaseKeys(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)] = v;
  }
  return out;
}

/**
 * `celilo events run-hook <module> <sub-name> [<event_id>]` — the generic
 * runner a `hook:` subscription resolves to (v2/EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md).
 *
 * The dispatcher spawns this as a fault-isolated subprocess. It re-reads the
 * module's manifest to find the named subscription's `hook` + `hook_inputs`,
 * assembles the hook inputs as `{ ...hook_inputs, ...snakeCase(eventPayload) }`,
 * and runs the hook through the normal backend executor (config + decrypted
 * secrets + the module's own capabilities injected). It is dumb pass-through —
 * it knows nothing about DNS or any specific event type.
 */
export async function handleEventsRunHook(args: string[]): Promise<CommandResult> {
  const moduleId = args[0];
  const subName = args[1];
  // Event id: an explicit 3rd arg wins, else the dispatcher's $EVENT_ID.
  const idStr = args[2] ?? process.env.EVENT_ID;
  if (!moduleId || !subName) {
    return {
      success: false,
      error: 'usage: celilo events run-hook <module> <sub-name> [<event_id>]',
    };
  }
  const eventId = Number(idStr);
  if (!idStr || !Number.isInteger(eventId)) {
    return {
      success: false,
      error: 'events run-hook requires an event id (3rd arg or $EVENT_ID)',
    };
  }

  const db = getDb();
  const module = db.select().from(modules).where(eq(modules.id, moduleId)).get();
  if (!module) return { success: false, error: `Module not found: ${moduleId}` };

  const manifest = module.manifestData as ModuleManifest;
  const sub = (manifest.subscriptions ?? []).find((s) => s.name === subName);
  if (!sub) {
    return { success: false, error: `Module '${moduleId}' has no subscription named '${subName}'` };
  }
  if (!sub.hook) {
    return {
      success: false,
      error: `Subscription '${subName}' on '${moduleId}' is not a hook subscription`,
    };
  }

  const bus = openCliBus();
  let payload: Record<string, unknown> = {};
  let eventType: string;
  try {
    const event = bus.getEvent(eventId);
    if (!event) return { success: false, error: `Event ${eventId} not found on the bus` };
    eventType = event.type;
    if (event.payload && typeof event.payload === 'object') {
      payload = event.payload as Record<string, unknown>;
    }
  } finally {
    bus.close();
  }

  const inputs: Record<string, unknown> = {
    ...(sub.hook_inputs ?? {}),
    ...snakeCaseKeys(payload),
  };

  const logger = createConsoleLogger(moduleId, sub.hook);
  const result = await runNamedHook(moduleId, sub.hook as HookName, db, logger, { inputs });

  if (result.notDefined) {
    return { success: false, error: `Module '${moduleId}' declares no '${sub.hook}' hook to run` };
  }
  if (!result.success) {
    return { success: false, error: result.error ?? `hook '${sub.hook}' failed` };
  }
  return {
    success: true,
    message: `Ran ${moduleId}.${sub.hook} for event ${eventId} (${eventType})`,
  };
}

export async function handleEventsTail(
  _args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const bus = openCliBus();
  try {
    const limit = flags.limit ? Number(flags.limit) : 50;
    const type = typeof flags.type === 'string' ? flags.type : undefined;
    return jsonResult(bus.recentEvents({ limit, type }));
  } finally {
    bus.close();
  }
}

export async function handleEventsListSubscribers(): Promise<CommandResult> {
  const bus = openCliBus();
  try {
    const rows = bus.db
      .query<
        {
          name: string;
          pattern: string;
          handler: string;
          max_attempts: number;
          timeout_ms: number;
        },
        []
      >('SELECT name, pattern, handler, max_attempts, timeout_ms FROM subscribers ORDER BY name')
      .all();
    return jsonResult(rows);
  } finally {
    bus.close();
  }
}

export async function handleEventsListPending(
  _args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const bus = openCliBus();
  try {
    const subscriber = typeof flags.subscriber === 'string' ? flags.subscriber : undefined;
    const limit = flags.limit ? Number(flags.limit) : 100;
    return jsonResult(bus.pendingDeliveries({ subscriber, limit }));
  } finally {
    bus.close();
  }
}

export async function handleEventsDrain(
  _args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const bus = openCliBus();
  try {
    const concurrency = flags.concurrency ? Number(flags.concurrency) : undefined;
    const result = await drainOnce(bus, { concurrency });
    return jsonResult({ ...result, dbPath: shortenPath(getEventBusPath()) });
  } finally {
    bus.close();
  }
}

/**
 * Run the long-running dispatcher in the foreground. Blocks until
 * SIGINT/SIGTERM. Pair with `celilo events status` from another shell
 * to confirm it's healthy.
 */
export async function handleEventsRun(
  _args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const bus = openCliBus();
  const handle = runDispatcher(bus, {
    pollIntervalMs: flags['poll-ms'] ? Number(flags['poll-ms']) : undefined,
    concurrency: flags.concurrency ? Number(flags.concurrency) : undefined,
    haltOnRecovery: hasFlag(flags, 'halt-on-recovery'),
  });
  console.error(
    `[celilo events] dispatcher running (pid ${process.pid}, db ${shortenPath(getEventBusPath())}). Ctrl-C to stop.`,
  );

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.error(`[celilo events] received ${signal}, stopping...`);
    await handle.stop();
    bus.close();
    process.exit(0);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  await new Promise(() => {}); // hold open
  return { success: true, message: '' }; // unreachable
}

export async function handleEventsEmit(
  args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const type = getArg(args, 0);
  if (!type) {
    return { success: false, error: 'Usage: celilo events emit <type> [<payload-json>]' };
  }
  const payloadRaw = getArg(args, 1);
  let payload: unknown = undefined;
  if (payloadRaw !== undefined) {
    try {
      payload = JSON.parse(payloadRaw);
    } catch (err) {
      return {
        success: false,
        error: `Invalid JSON payload: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  const bus = openCliBus();
  try {
    const event = bus.emitRaw(type, payload, {
      dedupKey: typeof flags['dedup-key'] === 'string' ? flags['dedup-key'] : undefined,
      emittedBy: typeof flags['emitted-by'] === 'string' ? flags['emitted-by'] : 'celilo-cli',
    });
    return jsonResult(event);
  } finally {
    bus.close();
  }
}

export async function handleEventsAck(
  args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const eventId = getArg(args, 0);
  if (!eventId) return { success: false, error: 'Usage: celilo events ack <event_id>' };
  const eId = Number(eventId);
  if (!Number.isFinite(eId)) return { success: false, error: 'event_id must be a number' };
  const bus = openCliBus();
  try {
    const subscriberId = resolveSubscriberId(bus, eId, flags);
    if (subscriberId === null) {
      return {
        success: false,
        error: `No running delivery for event ${eId}; pass --subscriber <id>`,
      };
    }
    bus.markSucceeded({ eventId: eId, subscriberId });
    return jsonResult({ ok: true, eventId: eId, subscriberId });
  } finally {
    bus.close();
  }
}

export async function handleEventsFail(
  args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const eventId = getArg(args, 0);
  if (!eventId)
    return { success: false, error: 'Usage: celilo events fail <event_id> --error <msg>' };
  const eId = Number(eventId);
  if (!Number.isFinite(eId)) return { success: false, error: 'event_id must be a number' };
  const errorMsg = typeof flags.error === 'string' ? flags.error : 'handler failed';
  const noRetry = hasFlag(flags, 'no-retry');
  const bus = openCliBus();
  try {
    const subscriberId = resolveSubscriberId(bus, eId, flags);
    if (subscriberId === null) {
      return {
        success: false,
        error: `No running delivery for event ${eId}; pass --subscriber <id>`,
      };
    }
    if (noRetry) {
      bus.markFailed({ eventId: eId, subscriberId }, new Error(errorMsg), { abandoned: true });
    } else {
      bus.markFailed({ eventId: eId, subscriberId }, new Error(errorMsg));
    }
    return jsonResult({ ok: true, eventId: eId, subscriberId, abandoned: noRetry });
  } finally {
    bus.close();
  }
}

/**
 * `celilo events repair` / `celilo events resume` — run the
 * crash-recovery sweep. Resets stuck `running` deliveries to `pending`
 * so the next dispatcher tick picks them up. `resume` is the
 * operator-facing alias for the halt-on-recovery acknowledgment flow.
 */
export async function handleEventsRepair(): Promise<CommandResult> {
  const bus = openCliBus();
  try {
    const result = recoverFromCrash(bus);
    return jsonResult({
      recovered: result.recovered,
      stuckCount: result.stuckCount,
      lastHeartbeatAgeMs: result.lastHeartbeatAgeMs,
    });
  } finally {
    bus.close();
  }
}

/**
 * `celilo events respond` — start a responder against the bus and
 * block. Two modes:
 *
 *   - **Interactive (default).** Same code path as the in-deploy
 *     terminal-responder, but spawned from a separate shell so an
 *     operator can answer config / secret / ensure prompts for a
 *     deploy running elsewhere. Blocks on SIGINT/SIGTERM. Use case:
 *     deploy in shell A; this shell B types the answers.
 *
 *   - **Non-interactive (`--values <file>`).** Reads a JSON values
 *     map from the given file and replies programmatically. Used by
 *     the `celilo-config-responder` AI subagent and any other
 *     scripted operator that wants to drive a deploy without typing.
 *     Exits when the bus has been quiet for `--idle-timeout` (default
 *     30s) or after `--max-duration` (default 10m), whichever comes
 *     first. Outputs a final JSON summary on stdout.
 *
 * The first reply still wins, so multiple responders racing on the
 * same query is fine — whoever answers first wins; the rest log a
 * "stale-reply" event that's audit-only.
 *
 * Values-file shape:
 * ```json
 * {
 *   "config":  { "module.key": "value", ... },
 *   "secrets": { "module.key": "value", ... },
 *   "ensures": {
 *     "provider.ensureId": {
 *       "configValues": { "config.target": "value" },
 *       "secretValues": { "secret.target": "value" }
 *     }
 *   }
 * }
 * ```
 */
export async function handleEventsRespond(
  _args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const valuesPath = typeof flags.values === 'string' ? flags.values : undefined;
  if (valuesPath) {
    return runProgrammaticResponder(valuesPath, flags);
  }

  const { startTerminalResponder } = await import('../../services/terminal-responder');
  const handle = startTerminalResponder();
  console.error(
    `[celilo events respond] terminal responder running (pid ${process.pid}). Ctrl-C to stop.`,
  );

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.error(`[celilo events respond] received ${signal}, stopping...`);
    handle.close();
    process.exit(0);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  await new Promise(() => {}); // hold open
  return { success: true, message: '' }; // unreachable
}

/**
 * Read values JSON, start a programmatic responder, and exit when
 * the bus is quiet for `--idle-timeout` or after `--max-duration`.
 * Returns a CommandResult with the summary so the JSON-result CLI
 * envelope wraps it.
 */
async function runProgrammaticResponder(
  valuesPath: string,
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const { readFileSync } = await import('node:fs');
  const { startProgrammaticResponder } = await import('../../services/programmatic-responder');
  const { getDb } = await import('../../db/client');
  const { getEventBusPath } = await import('../../config/paths');

  let values: import('../../services/programmatic-responder').ResponderValues;
  try {
    values = JSON.parse(readFileSync(valuesPath, 'utf-8'));
  } catch (err) {
    return {
      success: false,
      error: `Failed to read --values file ${valuesPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const idleTimeoutMs = parseDurationMs(flags['idle-timeout'], 30_000);
  const maxDurationMs = parseDurationMs(flags['max-duration'], 600_000);

  const db = getDb();
  const startedAt = Date.now();
  const handle = startProgrammaticResponder({
    busDbPath: getEventBusPath(),
    db,
    values,
    onMissing: 'skip',
    emittedBy: typeof flags.emittedBy === 'string' ? flags.emittedBy : 'cli:respond',
  });

  console.error(
    `[celilo events respond] programmatic responder running (pid ${process.pid}, idle ${idleTimeoutMs}ms, max ${maxDurationMs}ms).`,
  );

  let stopping = false;
  let stopReason: 'idle' | 'max-duration' | 'signal' = 'idle';
  const buildSummary = (): { success: true; message: string; data: unknown } => {
    if (!stopping) {
      stopping = true;
      handle.close();
    }
    const summary = {
      exitReason: stopReason,
      durationMs: Date.now() - startedAt,
      answered: handle.answered(),
      missed: handle.missed(),
    };
    return { success: true, message: JSON.stringify(summary, null, 2), data: summary };
  };

  process.on('SIGINT', () => {
    stopReason = 'signal';
    const r = buildSummary();
    console.error(r.message);
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    stopReason = 'signal';
    const r = buildSummary();
    console.error(r.message);
    process.exit(0);
  });

  // Poll for idle/max-duration. Each tick: if (now - lastActivity) > idle and
  // we've seen at least one event, exit. If now - start > max-duration,
  // exit regardless.
  const pollMs = 500;
  while (true) {
    await new Promise((r) => setTimeout(r, pollMs));
    const now = Date.now();
    if (now - startedAt > maxDurationMs) {
      stopReason = 'max-duration';
      break;
    }
    if (handle.eventCount() > 0 && now - handle.lastActivityAt() > idleTimeoutMs) {
      stopReason = 'idle';
      break;
    }
  }

  return buildSummary();
}

/**
 * Parse a duration flag value. Accepts plain milliseconds (e.g.
 * `30000`), or suffixed values (`30s`, `5m`, `1h`). Falls back to
 * the default if the flag isn't a string.
 */
function parseDurationMs(flag: string | boolean | undefined, defaultMs: number): number {
  if (typeof flag !== 'string') return defaultMs;
  const m = flag.match(/^(\d+)(ms|s|m|h)?$/);
  if (!m) return defaultMs;
  const n = Number(m[1]);
  const unit = m[2] ?? 'ms';
  switch (unit) {
    case 'ms':
      return n;
    case 's':
      return n * 1000;
    case 'm':
      return n * 60_000;
    case 'h':
      return n * 3_600_000;
    default:
      return defaultMs;
  }
}

/**
 * `celilo events install-daemon` — write a systemd user unit (Linux)
 * or launchd plist (macOS) that runs the dispatcher under supervision.
 * Writes the file but doesn't touch supervisor state — the operator
 * runs `systemctl --user enable --now ...` themselves so any change
 * is visible.
 */
export async function handleEventsInstallDaemon(
  _args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  try {
    const result = installDaemon({
      celiloPath: typeof flags['celilo-path'] === 'string' ? flags['celilo-path'] : undefined,
      pollMs: flags['poll-ms'] ? Number(flags['poll-ms']) : undefined,
      concurrency: flags.concurrency ? Number(flags.concurrency) : undefined,
    });
    const lines = [
      `Wrote ${result.platform} unit: ${shortenPath(result.unitPath)}`,
      `  celilo:   ${shortenPath(result.celiloPath)}`,
      `  bus DB:   ${shortenPath(result.busDbPath)}`,
      '',
      'Next steps (run these yourself — install does not touch supervisor state):',
      ...result.nextSteps.map((s) => `  ${s}`),
    ];
    return { success: true, message: lines.join('\n'), data: result };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * `celilo events uninstall-daemon` — remove the supervisor unit file.
 * Symmetrical: prints the operator-facing disable steps, doesn't run
 * them.
 */
export async function handleEventsUninstallDaemon(): Promise<CommandResult> {
  try {
    const result = uninstallDaemon();
    const lines = [
      result.removed
        ? `Removed unit: ${shortenPath(result.unitPath)}`
        : `No unit file at ${shortenPath(result.unitPath)} — nothing to remove.`,
      '',
      'Next steps:',
      ...result.nextSteps.map((s) => `  ${s}`),
    ];
    return { success: true, message: lines.join('\n'), data: result };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * `celilo events show-daemon` — print whatever unit file is currently
 * installed so the operator can see exactly what the supervisor will
 * run, without grepping into platform-specific paths.
 */
export async function handleEventsShowDaemon(): Promise<CommandResult> {
  const result = readInstalledUnit();
  if (!result.exists) {
    return {
      success: true,
      message: `No supervisor unit installed at ${shortenPath(result.path)}\n\nRun \`celilo events install-daemon\` to create one.`,
    };
  }
  return {
    success: true,
    message: `${shortenPath(result.path)}:\n\n${result.content}`,
    data: { path: result.path, content: result.content },
  };
}

function resolveSubscriberId(
  bus: ReturnType<typeof openCliBus>,
  eventId: number,
  flags: Record<string, string | boolean>,
): number | null {
  if (typeof flags.subscriber === 'string' || typeof flags.subscriber === 'number') {
    return Number(flags.subscriber);
  }
  const row = bus.db
    .query<{ subscriber_id: number }, [number]>(
      `SELECT subscriber_id FROM deliveries
        WHERE event_id = ? AND status = 'running'
        ORDER BY started_at DESC LIMIT 1`,
    )
    .get(eventId);
  return row?.subscriber_id ?? null;
}
