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
import { getEventBusPath, shortenPath } from '../../config/paths';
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
 * `celilo events respond` — start a terminal-responder against the
 * bus and block. Exact same code path as the in-deploy responder, but
 * spawned from a separate shell so an operator can answer config /
 * secret / ensure prompts for a deploy running elsewhere.
 *
 * Use case: deploy is running in shell A under cele2e or in CI; this
 * shell B answers the prompts. The deploy doesn't know or care which
 * responder won — just that someone replied.
 *
 * Blocks on SIGINT/SIGTERM. The first reply still wins, so if the
 * deploy ALSO has its own terminal-responder, both this and that one
 * race for each event; whoever types first answers it.
 */
export async function handleEventsRespond(): Promise<CommandResult> {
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
