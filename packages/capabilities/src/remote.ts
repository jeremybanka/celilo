/**
 * @celilo/capabilities — remote-ops primitives.
 *
 * The SINGLE seam that builds an `ssh root@<host> <cmd>` invocation. Module
 * hooks call these typed primitives instead of hand-building SSH strings —
 * see v2/UNIFIED_MANAGEMENT.md ("modules never SSH"). Raw SSH lives only here
 * and in Ansible's transport; everything a hook needs against a remote box
 * routes through a primitive built on `remoteExec`.
 *
 * `runner` is injectable on every primitive (default: the real execSync-backed
 * `execRunner`) so module unit tests drive them with `createMockRunner`.
 */

import { type RunOptions, type RunResult, type Runner, execRunner } from './testing';
import type { DeployedSystem } from './types';
import { shellEscape } from './utils';

/**
 * SSH options shared by every primitive: skip host-key prompts (celilo
 * provisions ephemeral hosts whose keys it doesn't pre-trust) and cap connect
 * time so a dead host fails fast instead of hanging the hook on its
 * idle-timeout.
 */
const SSH_OPTS = '-o StrictHostKeyChecking=no -o ConnectTimeout=5';

/**
 * Run a command on a deployed system over SSH, returning the outcome as data
 * (a non-zero remote exit is `ok: false`, never a throw — callers handle
 * failure as data). This is the one place in the codebase that builds an
 * `ssh root@…` invocation; every other primitive routes through it.
 */
export function remoteExec(
  system: DeployedSystem,
  command: string,
  opts: RunOptions = {},
  runner: Runner = execRunner,
): RunResult {
  const ssh = `ssh ${SSH_OPTS} root@${system.ipv4_address} ${shellEscape(command)}`;
  return runner(ssh, opts);
}

/**
 * A read-only health check to run against a system. Discriminated so each
 * variant carries only the fields it needs.
 */
export type ProbeCheck =
  | { kind: 'systemd'; unit: string }
  | { kind: 'http'; url: string; expectStatus?: number }
  | { kind: 'command'; command: string; expectStdoutIncludes?: string };

export interface ProbeResult {
  /** True if the check passed. */
  healthy: boolean;
  /** Human-readable detail for the health report — pass note or fail reason. */
  detail: string;
}

/**
 * Run a read-only health probe against a system over SSH. Replaces the
 * hand-rolled `ssh … systemctl is-active` / `ssh … curl localhost` strings
 * scattered through module health-checks.
 *
 * Read-only by construction — a probe never mutates the box (that is
 * `converge`/`restartService`). For HTTP, curl runs *on* the box so the check
 * doesn't depend on Caddy or public DNS being up.
 */
export function probe(
  system: DeployedSystem,
  check: ProbeCheck,
  runner: Runner = execRunner,
): ProbeResult {
  switch (check.kind) {
    case 'systemd': {
      const r = remoteExec(system, `systemctl is-active ${shellEscape(check.unit)}`, {}, runner);
      const state = r.stdout.trim();
      return state === 'active'
        ? { healthy: true, detail: `${check.unit} is active` }
        : {
            healthy: false,
            detail: `${check.unit} is ${state || r.stderr.trim() || 'unreachable'}`,
          };
    }
    case 'http': {
      const want = check.expectStatus ?? 200;
      const cmd = `curl -s --connect-timeout 5 --max-time 10 -o /dev/null -w '%{http_code}' ${shellEscape(check.url)}`;
      const r = remoteExec(system, cmd, {}, runner);
      const code = r.stdout.trim();
      return code === String(want)
        ? { healthy: true, detail: `GET ${check.url} → ${code}` }
        : {
            healthy: false,
            detail: `GET ${check.url} → ${code || 'unreachable'} (wanted ${want})`,
          };
    }
    case 'command': {
      const r = remoteExec(system, check.command, {}, runner);
      const ok =
        r.ok &&
        (check.expectStdoutIncludes === undefined || r.stdout.includes(check.expectStdoutIncludes));
      return ok
        ? { healthy: true, detail: r.stdout.trim() || 'ok' }
        : { healthy: false, detail: r.stdout.trim() || r.stderr.trim() || 'command failed' };
    }
  }
}
