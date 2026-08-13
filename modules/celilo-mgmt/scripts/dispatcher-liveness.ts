/**
 * Shared dispatcher-liveness probe for celilo-mgmt's hooks
 * (ISS-0086 / designs/DISPATCHER_DAEMON_AND_TIMER_EVENTS.md A3).
 *
 * Shells out to `celilo events status` (bus.health() as JSON) and reads the
 * status field.
 *
 * This used to regex the field out of the raw text rather than parse it,
 * because the CLI rendered every line through a decorating formatter and the
 * output was not valid JSON. That was fixed in celilo#698: `events status`
 * carries `rawOutput`, so its stdout is a JSON document, and a gate
 * (`apps/celilo/src/cli/json-output.test.ts`) keeps it one. Parsing it is now
 * the honest read — and a celilo old enough to still decorate the output fails
 * here with a message that says so, rather than being quietly tolerated.
 */

import { execSync } from 'node:child_process';

export type DispatcherStatus = 'healthy' | 'recovering' | 'stuck' | 'no_dispatcher';

const DISPATCHER_STATUSES: readonly DispatcherStatus[] = [
  'healthy',
  'recovering',
  'stuck',
  'no_dispatcher',
];

function isDispatcherStatus(value: unknown): value is DispatcherStatus {
  return typeof value === 'string' && (DISPATCHER_STATUSES as readonly string[]).includes(value);
}

export const DISPATCHER_REMEDIATION =
  'No event dispatcher is running on this box, so event-driven reconciles ' +
  '(public_web routes → caddy, timer.tick.* → scheduled hooks) would never deliver. ' +
  'Fix: on a systemd/launchd box, redeploy celilo-mgmt (its role installs + enables ' +
  'the supervisor unit) or run `celilo events install-daemon --system` and the ' +
  'printed enable steps; in a containerized/dev environment, start one with ' +
  '`nohup celilo events run &`.';

/**
 * Probe the bus once. Throws when `celilo events status` itself fails
 * or its output carries no status field — both mean the bus is not
 * answerable, which callers treat the same as no dispatcher.
 */
export function probeDispatcher(): DispatcherStatus {
  return parseDispatcherStatus(execSync('celilo events status', { encoding: 'utf-8' }));
}

/**
 * Read the dispatcher status out of `celilo events status` stdout.
 *
 * Split from the `execSync` above so the parsing — the part with the failure
 * modes — is testable without a celilo on PATH (Rule 2.3).
 */
export function parseDispatcherStatus(out: string): DispatcherStatus {
  let health: unknown;
  try {
    health = JSON.parse(out);
  } catch {
    throw new Error(
      `\`celilo events status\` did not emit JSON. Its stdout should be a bus-health document; a celilo predating celilo#698 decorates it instead. Output was:\n${out}`,
    );
  }

  const status = (health as { status?: unknown } | null)?.status;
  if (!isDispatcherStatus(status)) {
    throw new Error(
      `\`celilo events status\` reported no recognised status (got ${JSON.stringify(status)}); ` +
        `expected one of ${DISPATCHER_STATUSES.join(', ')}.`,
    );
  }
  return status;
}

/**
 * Wait for a live dispatcher heartbeat, polling up to `attempts` times
 * one second apart — the role may have started the unit only moments
 * ago. Returns the final status; never throws on `no_dispatcher`
 * (callers decide how loud to be), only on an unanswerable bus.
 */
export async function waitForDispatcher(attempts = 5): Promise<DispatcherStatus> {
  let status: DispatcherStatus = 'no_dispatcher';
  for (let i = 0; i < attempts; i++) {
    status = probeDispatcher();
    if (status !== 'no_dispatcher') return status;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return status;
}
