/**
 * Shared dispatcher-liveness probe for celilo-mgmt's hooks
 * (ISS-0086 / designs/DISPATCHER_DAEMON_AND_TIMER_EVENTS.md A3).
 *
 * Shells out to `celilo events status` (bus.health() as JSON) and
 * extracts the status field. Tolerant of the CLI's clack framing —
 * we regex the JSON field rather than parse the whole decorated
 * output.
 */

import { execSync } from 'node:child_process';

export type DispatcherStatus = 'healthy' | 'recovering' | 'stuck' | 'no_dispatcher';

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
  const out = execSync('celilo events status', { encoding: 'utf-8' });
  const match = out.match(/"status":\s*"(healthy|recovering|stuck|no_dispatcher)"/);
  if (!match) {
    throw new Error(`could not read bus health from \`celilo events status\` output:\n${out}`);
  }
  return match[1] as DispatcherStatus;
}

/**
 * Wait for a live dispatcher heartbeat, polling up to `attempts` times
 * one second apart — the role may have started the unit only moments
 * ago. Returns the final status; never throws on `no_dispatcher`
 * (callers decide how loud to be), only on an unanswerable bus.
 */
export async function waitForDispatcher(attempts: number = 5): Promise<DispatcherStatus> {
  let status: DispatcherStatus = 'no_dispatcher';
  for (let i = 0; i < attempts; i++) {
    status = probeDispatcher();
    if (status !== 'no_dispatcher') return status;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return status;
}
