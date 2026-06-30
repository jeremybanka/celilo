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
import { shellEscape } from './utils';

/**
 * The minimum a primitive needs to reach a host: its IPv4 address. A full
 * `DeployedSystem` satisfies this structurally (the common case), but a module
 * that addresses a machine by config (e.g. iptables' `firewall_ip`) can pass a
 * bare `{ ipv4_address }` — those hosts have no `DeployedSystem`.
 */
export interface RemoteTarget {
  ipv4_address: string;
}

/**
 * SSH options shared by every primitive. celilo provisions ephemeral hosts
 * whose keys rotate, so we skip host-key prompts AND keep no known_hosts entry
 * (otherwise a reprovisioned host trips a key-mismatch), silence ssh's own
 * warnings, and cap connect time so a dead host fails fast rather than hanging
 * the hook on its idle-timeout.
 */
const SSH_OPTS =
  '-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=5';

/**
 * Run a command on a deployed system over SSH, returning the outcome as data
 * (a non-zero remote exit is `ok: false`, never a throw — callers handle
 * failure as data). This is the one place in the codebase that builds an
 * `ssh root@…` invocation; every other primitive routes through it.
 */
/** Build the `ssh root@<host> <escaped-cmd>` invocation shared by every primitive. */
function sshInvocation(target: RemoteTarget, command: string): string {
  return `ssh ${SSH_OPTS} root@${target.ipv4_address} ${shellEscape(command)}`;
}

export function remoteExec(
  target: RemoteTarget,
  command: string,
  opts: RunOptions = {},
  runner: Runner = execRunner,
): RunResult {
  return runner(sshInvocation(target, command), opts);
}

/**
 * Run a producer command on the box and stream its stdout to a LOCAL file. The
 * redirect (`> localPath`) happens in the local shell, so the bytes flow
 * ssh→file and never pass through Node's string capture — binary (tar, pg_dump,
 * sqlite snapshots) is preserved byte-for-byte. Use for backups.
 *
 *   streamBackup(sys, 'tar -cf - -C /var/lib/forgejo repositories', '/backup/repos.tar')
 */
export function streamBackup(
  target: RemoteTarget,
  producerCommand: string,
  localPath: string,
  runner: Runner = execRunner,
  opts: RunOptions = {},
): RunResult {
  return runner(`${sshInvocation(target, producerCommand)} > ${shellEscape(localPath)}`, opts);
}

/**
 * Stream a LOCAL file into a consumer command's stdin on the box. The pipe
 * (`cat localPath | ssh …`) happens in the local shell, so the bytes flow
 * file→ssh→remote-stdin and never pass through Node — binary-safe. Use for
 * restores.
 *
 *   streamRestore(sys, '/restore/repos.tar', 'tar -xf - -C /var/lib/forgejo')
 */
export function streamRestore(
  target: RemoteTarget,
  localPath: string,
  consumerCommand: string,
  runner: Runner = execRunner,
  opts: RunOptions = {},
): RunResult {
  return runner(`cat ${shellEscape(localPath)} | ${sshInvocation(target, consumerCommand)}`, opts);
}

/** Pull a remote file to a local path (binary-safe). Sugar over streamBackup. */
export function fetchFile(
  target: RemoteTarget,
  remotePath: string,
  localPath: string,
  runner: Runner = execRunner,
  opts: RunOptions = {},
): RunResult {
  return streamBackup(target, `cat ${shellEscape(remotePath)}`, localPath, runner, opts);
}

/** Push a local file to a remote path (binary-safe). Sugar over streamRestore. */
export function pushFile(
  target: RemoteTarget,
  localPath: string,
  remotePath: string,
  runner: Runner = execRunner,
  opts: RunOptions = {},
): RunResult {
  return streamRestore(target, localPath, `cat > ${shellEscape(remotePath)}`, runner, opts);
}

export interface WaitForOptions {
  /** Max number of polls before giving up. Default 30. */
  attempts?: number;
  /** Delay between polls, in ms. Default 5000. */
  intervalMs?: number;
  /**
   * Called after each failed poll with the 1-based attempt number — use it to
   * emit a heartbeat log so the hook's idle-timeout doesn't fire during a long
   * wait. `waitFor` takes no logger dependency of its own.
   */
  onAttempt?: (attempt: number) => void;
}

/**
 * Poll an async predicate until it returns true or the attempts are exhausted.
 * A combinator over the other primitives — `waitFor` itself never touches the
 * remote; pass a thunk that wraps `probe` (or `runAppCommand`):
 *
 *   await waitFor(() => probe(sys, { kind: 'http', url }, run).healthy,
 *                 { onAttempt: (n) => logger.info(`waiting… ${n * 5}s`) });
 *
 * Checks the predicate first (an already-ready condition returns at once), then
 * sleeps `intervalMs` between further checks. Returns whether it succeeded.
 */
export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  opts: WaitForOptions = {},
): Promise<boolean> {
  const attempts = opts.attempts ?? 30;
  const intervalMs = opts.intervalMs ?? 5000;
  for (let i = 0; i < attempts; i++) {
    if (await predicate()) return true;
    opts.onAttempt?.(i + 1);
    if (i < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
  return false;
}

/** systemd actions a module may drive on a unit via `serviceCtl`. */
export type ServiceAction = 'start' | 'stop' | 'restart' | 'reload' | 'enable' | 'disable';

/**
 * Control a systemd unit on a system (start/stop/restart/reload/enable/disable).
 * Replaces hand-built `ssh … systemctl …`. Returns the `RunResult` (a non-zero
 * exit is `ok: false`, never a throw) so the caller decides whether a failure is
 * fatal (a deploy) or best-effort (a teardown).
 *
 * MUTATING — for read-only liveness use `probe`; for app-native reloads that
 * aren't systemd (`caddy reload`, `docker compose up`) the desired-state path is
 * `converge`, with `runAppCommand` as the escape hatch.
 */
export function serviceCtl(
  target: RemoteTarget,
  unit: string,
  action: ServiceAction,
  runner: Runner = execRunner,
  opts: RunOptions = {},
): RunResult {
  return remoteExec(target, `systemctl ${action} ${unit}`, opts, runner);
}

/**
 * Run an arbitrary command on a system and return its result. **The escape
 * hatch.** Reach for a capability method, `converge`, `serviceCtl`, or `probe`
 * first; use this only when an app exposes no HTTP API and the work is neither
 * desired-state nor a service action (e.g. removing app state on teardown).
 *
 * Every call site MUST carry an inline `// escape-hatch: <why no capability /
 * HTTP / converge path exists>` comment — the recurrence-gate lint flags an
 * uncommented one. For a secret on the command line (token mint, credential
 * register), use `runAppCommandWithSecret` instead so it never lands on argv.
 */
export function runAppCommand(
  target: RemoteTarget,
  command: string,
  runner: Runner = execRunner,
  opts: RunOptions = {},
): RunResult {
  return remoteExec(target, command, opts, runner);
}

/**
 * Like `runAppCommand`, but for a command that needs a SECRET on its command
 * line (a token mint, a credential register) where the app exposes no HTTP API.
 * The secret is delivered on the remote command's STDIN and read into the shell
 * variable `SECRET` before the command runs — so the plaintext never appears in
 * the ssh invocation (and thus not in logs, shell history, or the recorded
 * runner call). Reference it as `"$SECRET"` in `command`.
 *
 * Same escape-hatch discipline as `runAppCommand`: every call site MUST carry an
 * inline `// escape-hatch: <why>` comment.
 *
 *   runAppCommandWithSecret(sys, 'act_runner register --token "$SECRET"', token, run)
 */
export function runAppCommandWithSecret(
  target: RemoteTarget,
  command: string,
  secret: string,
  runner: Runner = execRunner,
  opts: RunOptions = {},
): RunResult {
  // `IFS= read -r SECRET` consumes one stdin line into SECRET (preserving any
  // whitespace) before the command runs; the command references "$SECRET". The
  // plaintext travels via stdin, never argv — so the ssh string is secret-free.
  const wrapped = `IFS= read -r SECRET; ${command}`;
  return remoteExec(target, wrapped, { ...opts, input: `${secret}\n` }, runner);
}

/**
 * A read-only health check to run against a system. Discriminated so each
 * variant carries only the fields it needs.
 */
export type ProbeCheck =
  | { kind: 'systemd'; unit: string }
  | {
      kind: 'http';
      url: string;
      /** Acceptable HTTP status(es). Default 200. Pass a list for e.g. a
       *  reverse proxy that may answer 200 or 308 (HTTPS redirect). */
      expectStatus?: number | number[];
      /** Extra request headers, e.g. `{ Host: 'app.example.com' }` to probe a
       *  named vhost via `curl http://localhost`. */
      headers?: Record<string, string>;
    }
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
  target: RemoteTarget,
  check: ProbeCheck,
  runner: Runner = execRunner,
  opts: RunOptions = {},
): ProbeResult {
  switch (check.kind) {
    case 'systemd': {
      // unit is a controlled systemd identifier (no shell metachars); the outer
      // remoteExec escape covers the local→ssh layer.
      const r = remoteExec(target, `systemctl is-active ${check.unit}`, opts, runner);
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
      const accepted = Array.isArray(want) ? want.map(String) : [String(want)];
      const headerArgs = Object.entries(check.headers ?? {})
        .map(([k, v]) => `-H ${shellEscape(`${k}: ${v}`)}`)
        .join(' ');
      const cmd = `curl -s --connect-timeout 5 --max-time 10 -o /dev/null -w '%{http_code}'${
        headerArgs ? ` ${headerArgs}` : ''
      } ${shellEscape(check.url)}`;
      const r = remoteExec(target, cmd, opts, runner);
      const code = r.stdout.trim();
      return accepted.includes(code)
        ? { healthy: true, detail: `GET ${check.url} → ${code}` }
        : {
            healthy: false,
            detail: `GET ${check.url} → ${code || 'unreachable'} (wanted ${accepted.join('/')})`,
          };
    }
    case 'command': {
      const r = remoteExec(target, check.command, opts, runner);
      const ok =
        r.ok &&
        (check.expectStdoutIncludes === undefined || r.stdout.includes(check.expectStdoutIncludes));
      return ok
        ? { healthy: true, detail: r.stdout.trim() || 'ok' }
        : {
            healthy: false,
            detail: r.stdout.trim() || r.stderr.trim() || 'command failed',
          };
    }
  }
}
