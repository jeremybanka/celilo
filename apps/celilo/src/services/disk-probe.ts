/**
 * Disk-usage probe for the machine pool.
 *
 * Structurally a sibling of `machine-probe.ts` — same pool, same SSH bounding —
 * with one deliberate difference that is the whole reason this file has its own
 * comment.
 *
 * ⚠️ THE LOCAL BOX IS MEASURED, NOT EXEMPTED.
 *
 * `probeMachines()` reports the management server reachable WITHOUT probing it,
 * and that is correct there: celilo runs as a user with no SSH key for itself,
 * so `ssh root@127.0.0.1` fails on a perfectly healthy host — and the question
 * is meaningless anyway, since if this box were unreachable this code would not
 * be running.
 *
 * None of that transfers to disk. The management server stages backups, caches
 * modules, holds the celilo DB and writes the logs; it is the likeliest host in
 * the fleet to fill, and it is the host that DID fill. A disk check that copied
 * the probe's structure and inherited its local shortcut would skip the only
 * machine the check exists to protect — reporting "all clear" about a
 * filesystem it never looked at.
 *
 * So the local box reads `statfs` directly. There is no reachability question
 * to answer about the machine running the code, only a usage one.
 */

import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { DiskUsageResult } from './audit/disk-space';
import { listMachines } from './machine-pool';
import { LOCAL_MACHINE_IP } from './ssh-key-manager';

const execFileAsync = promisify(execFile);

/**
 * Percent-used the way `df` reports it.
 *
 * Deliberately not `1 - bavail/blocks`. A filesystem reserves blocks for root,
 * so free-to-root and free-to-everyone-else differ; `df` computes capacity
 * against the space an ordinary process can actually use, and an operator
 * comparing this alert to their own `df` output must see the same number.
 */
export function percentUsed(totalBlocks: number, freeBlocks: number, availBlocks: number): number {
  const used = totalBlocks - freeBlocks;
  const usable = used + availBlocks;
  if (usable <= 0) return 0;
  return Math.round((used / usable) * 100);
}

/** Parse the data row of `df -P /`. Returns null when the output is unusable. */
export function parseDfOutput(
  stdout: string,
): { usedPercent: number; availableBytes: number } | null {
  // -P guarantees one line per filesystem, so the row we want is the second.
  const line = stdout.trim().split('\n')[1];
  if (!line) return null;

  // Filesystem 1024-blocks Used Available Capacity Mounted-on
  const fields = line.trim().split(/\s+/);
  if (fields.length < 5) return null;

  const available = Number(fields[3]);
  const percent = Number(fields[4]?.replace('%', ''));
  if (!Number.isFinite(available) || !Number.isFinite(percent)) return null;

  return { usedPercent: percent, availableBytes: available * 1024 };
}

async function probeLocal(hostname: string, ipAddress: string): Promise<DiskUsageResult> {
  try {
    const stats = await statfs('/');
    return {
      hostname,
      ipAddress,
      usedPercent: percentUsed(stats.blocks, stats.bfree, stats.bavail),
      availableBytes: stats.bavail * stats.bsize,
    };
  } catch (err) {
    return {
      hostname,
      ipAddress,
      usedPercent: null,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

async function probeRemote(
  hostname: string,
  ipAddress: string,
  sshUser: string,
): Promise<DiskUsageResult> {
  try {
    // Same bounding as machine-probe: BatchMode so a password prompt can never
    // hang the probe, ConnectTimeout so an unresponsive host — the condition
    // this check exists to notice — cannot wedge it.
    const { stdout } = await execFileAsync(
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
        `${sshUser}@${ipAddress}`,
        'df -P /',
      ],
      { timeout: 8000 },
    );

    const parsed = parseDfOutput(stdout);
    if (!parsed) {
      return {
        hostname,
        ipAddress,
        usedPercent: null,
        message: `unparseable df output: ${stdout}`,
      };
    }
    return { hostname, ipAddress, ...parsed };
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    return {
      hostname,
      ipAddress,
      usedPercent: null,
      message: e.stderr?.trim() || e.message || 'df probe failed',
    };
  }
}

export async function probeDiskUsage(): Promise<DiskUsageResult[]> {
  const machines = await listMachines();
  return Promise.all(
    machines.map((m) =>
      m.ipAddress === LOCAL_MACHINE_IP
        ? probeLocal(m.hostname, m.ipAddress)
        : probeRemote(m.hostname, m.ipAddress, m.sshUser),
    ),
  );
}
