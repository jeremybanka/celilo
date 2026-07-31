/**
 * Running a built-in check for a monitor.
 *
 * Deliberately NOT `runAudit`. That runner computes all fourteen categories and
 * needs the whole world injected — proxmox connections, a registry client,
 * secret decryption, a terraform binary — which is the wrong cost and the wrong
 * failure surface for a check that runs every few minutes. A monitor owns one
 * category, so it calls that category directly.
 *
 * Only the categories the MVP schedules are wired. An unwired one fails loudly
 * rather than silently returning no findings, which the reconciler would read
 * as "nothing is wrong".
 */

import { auditMachinesReachable } from '../audit/machines-reachable';
import type { DriftCategory, DriftFinding } from '../audit/types';
import { probeMachines } from '../machine-probe';

/** Categories a monitor can currently schedule. */
export const SCHEDULABLE_BUILTIN_CHECKS: readonly DriftCategory[] = ['machines_reachable'];

export function isSchedulableBuiltin(category: string): category is DriftCategory {
  return (SCHEDULABLE_BUILTIN_CHECKS as readonly string[]).includes(category);
}

export async function runBuiltinCheckForMonitor(category: DriftCategory): Promise<DriftFinding[]> {
  if (category === 'machines_reachable') {
    return auditMachinesReachable({ results: await probeMachines() });
  }

  throw new Error(
    `Built-in check "${category}" is not schedulable yet. Schedulable: ${SCHEDULABLE_BUILTIN_CHECKS.join(', ')}.`,
  );
}
