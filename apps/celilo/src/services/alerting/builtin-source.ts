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

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { auditMachinesReachable } from '../audit/machines-reachable';
import type { MachineReachableResult } from '../audit/machines-reachable';
import type { DriftCategory, DriftFinding } from '../audit/types';
import { listMachines } from '../machine-pool';

const execFileAsync = promisify(execFile);

/** Categories a monitor can currently schedule. */
export const SCHEDULABLE_BUILTIN_CHECKS: readonly DriftCategory[] = ['machines_reachable'];

export function isSchedulableBuiltin(category: string): category is DriftCategory {
  return (SCHEDULABLE_BUILTIN_CHECKS as readonly string[]).includes(category);
}

/**
 * SSH-probe every pool machine.
 *
 * `BatchMode=yes` prevents a password prompt from hanging the probe forever,
 * and `ConnectTimeout` bounds the wait on an unresponsive host — the exact
 * condition this check exists to detect must not be the one that wedges it.
 */
async function probeMachines(): Promise<MachineReachableResult[]> {
  const machines = await listMachines();
  return Promise.all(
    machines.map(async (m): Promise<MachineReachableResult> => {
      try {
        await execFileAsync(
          'ssh',
          [
            '-o',
            'BatchMode=yes',
            '-o',
            'ConnectTimeout=5',
            '-o',
            'StrictHostKeyChecking=no',
            '-o',
            'UserKnownHostsFile=/dev/null',
            `${m.sshUser}@${m.ipAddress}`,
            'true',
          ],
          { timeout: 8000 },
        );
        return { id: m.id, hostname: m.hostname, ipAddress: m.ipAddress, reachable: true };
      } catch (err) {
        const e = err as { stderr?: string; message?: string };
        return {
          id: m.id,
          hostname: m.hostname,
          ipAddress: m.ipAddress,
          reachable: false,
          message: e.stderr?.trim() || e.message || 'SSH probe failed',
        };
      }
    }),
  );
}

export async function runBuiltinCheckForMonitor(category: DriftCategory): Promise<DriftFinding[]> {
  if (category === 'machines_reachable') {
    return auditMachinesReachable({ results: await probeMachines() });
  }

  throw new Error(
    `Built-in check "${category}" is not schedulable yet. Schedulable: ${SCHEDULABLE_BUILTIN_CHECKS.join(', ')}.`,
  );
}
