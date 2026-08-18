/**
 * @celilo/capabilities — remote-ops primitives.
 *
 * The SINGLE seam that builds an `ssh root@<host> <cmd>` invocation. Module
 * hooks call these typed primitives instead of hand-building SSH strings —
 * see openspec/changes/unified-management-no-ssh/proposal.md ("modules never SSH"). Raw SSH lives only here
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
  /**
   * SSH login user. Defaults to `root` — every fleet system celilo
   * provisions is reached as root. An OFF-FLEET target (a cPanel/shared
   * host celilo deploys to but does not govern) is an unprivileged account,
   * so `external_web` providers pass the account user here.
   */
  user?: string;
  /** SSH port. Defaults to 22; shared hosts often move it (e.g. 7822). */
  port?: number;
  /** Private key to authenticate with. Defaults to the agent/system key. */
  identityFile?: string;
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
/**
 * Build the `ssh <user>@<host> <escaped-cmd>` invocation shared by every
 * primitive. With `user`/`port`/`identityFile` omitted (the fleet case) the
 * string is byte-identical to the original `root@<ip>` form.
 */
function sshInvocation(target: RemoteTarget, command: string): string {
  const port = target.port === undefined ? '' : ` -p ${target.port}`;
  const identity = target.identityFile ? ` -i ${shellEscape(target.identityFile)}` : '';
  return `ssh ${SSH_OPTS}${port}${identity} ${target.user ?? 'root'}@${target.ipv4_address} ${shellEscape(command)}`;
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

/**
 * ONE-TIME credential bootstrap for an OFF-FLEET target: log in with the
 * account password and install celilo's public key in the remote
 * `~/.ssh/authorized_keys`, so every later operation authenticates with the
 * key and the password can be discarded (`external_web`, D3).
 *
 * The work itself is `ssh-copy-id` — part of OpenSSH, so no extra dependency,
 * and it already does the whole job idempotently: pick the default identity
 * (or `identityFile`), create `~/.ssh` with the right modes, and skip a key
 * that is already present. Using it also guarantees the key we INSTALL is the
 * key our later `ssh` calls OFFER, which hand-plumbing a configured public key
 * cannot promise.
 *
 * Password auth without `sshpass`: OpenSSH ≥8.4's `SSH_ASKPASS_REQUIRE=force`
 * makes ssh take the password from a helper program even with a tty attached.
 * The helper is a two-line script at a mktemp path that echoes
 * `$CELILO_SSH_PASSWORD`, and the password reaches it through the child
 * process ENV — never the command string, so it stays out of logs, shell
 * history, and the recorded runner call.
 */
export function installAuthorizedKey(
  target: RemoteTarget,
  password: string,
  runner: Runner = execRunner,
  opts: RunOptions = {},
): RunResult {
  // Force PASSWORD auth: if the key were already offered and accepted we'd
  // never exercise the password, so a wrong one would silently "succeed".
  const port = target.port === undefined ? '' : ` -p ${target.port}`;
  const identity = target.identityFile ? ` -i ${shellEscape(target.identityFile)}` : '';
  const copyId = `ssh-copy-id${identity}${port} ${SSH_OPTS} -o PreferredAuthentications=password -o PubkeyAuthentication=no -o NumberOfPasswordPrompts=1 ${target.user ?? 'root'}@${target.ipv4_address}`;

  const askpassBody = '#!/bin/sh\\necho "$CELILO_SSH_PASSWORD"\\n';
  const cmd = `A=$(mktemp) && printf '${askpassBody}' > "$A" && chmod 700 "$A" && SSH_ASKPASS="$A" SSH_ASKPASS_REQUIRE=force DISPLAY=:0 ${copyId}; rc=$?; rm -f "$A"; exit $rc`;

  return runner(cmd, {
    ...opts,
    env: { ...opts.env, CELILO_SSH_PASSWORD: password },
  });
}

export interface WaitForOptions {
  /**
   * Max number of polls before giving up. Default 30 — or unbounded when
   * `timeoutMs` is set, since a deadline is then the budget and an attempt cap
   * would silently cut the wait short of it.
   */
  attempts?: number;
  /**
   * Wall-clock budget for the whole wait. Use when the caller's limit is TIME
   * rather than a poll count — a per-poll cost that varies (each poll here may
   * make several SSH round trips) makes `attempts × intervalMs` a poor proxy
   * for elapsed time, and overrunning can trip a hook's idle-timeout.
   */
  timeoutMs?: number;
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
 * Poll an async predicate until it returns true, the attempts are exhausted, or
 * `timeoutMs` elapses. A combinator over the other primitives — `waitFor`
 * itself never touches the remote; pass a thunk that wraps a primitive:
 *
 *   await waitFor(() => probe(sys, { kind: 'systemd', unit }, run).healthy,
 *                 { onAttempt: (n) => logger.info(`waiting… ${n * 5}s`) });
 *
 * Checks the predicate first (an already-ready condition returns at once), then
 * sleeps `intervalMs` between further checks. Returns whether it succeeded.
 */
export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  opts: WaitForOptions = {},
): Promise<boolean> {
  const intervalMs = opts.intervalMs ?? 5000;
  const deadline = opts.timeoutMs === undefined ? undefined : Date.now() + opts.timeoutMs;
  const attempts = opts.attempts ?? (deadline === undefined ? 30 : Number.MAX_SAFE_INTEGER);
  for (let i = 0; i < attempts; i++) {
    if (await predicate()) return true;
    opts.onAttempt?.(i + 1);
    // Checked AFTER the poll, so a caller with a tiny budget still gets one
    // real check rather than giving up having observed nothing.
    if (deadline !== undefined && Date.now() >= deadline) return false;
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
 * Converge a runtime-computed config file onto a system: write it, validate it,
 * activate it, and roll back on failure — all in one atomic on-box script (one
 * SSH round-trip). This is the "converge" primitive of openspec/changes/unified-management-no-ssh/proposal.md
 * for config whose *content* is computed at hook-time from celilo's DB (caddy's
 * Caddyfile from `web_routes`, knot's Unbound views from the DNS ledger, the
 * firewall's ruleset from the port-forward registry) — content a static Ansible
 * render can't know.
 *
 * The rendered `content` rides STDIN (never a heredoc or base64 hack — newline-
 * safe). Sequence on the box: back up the existing file → write the new one →
 * run `validate`; if that fails, restore the backup and stop (a broken config is
 * never activated) → run `apply`; if that fails, restore the backup. `{path}` in
 * `validate`/`apply` is substituted with the (escaped) target path.
 *
 * On success the file that was just written is COPIED to `<path>.celilo-prev` —
 * a durable record of what celilo last rendered, so a caller that renders a
 * complete config can tell a removal it authored from one it cannot explain.
 * It is the new content, not the replaced file: retaining the replaced one left
 * the record a generation stale, so a rule celilo authored on the previous run
 * read as foreign state on the next one.
 */
export interface ApplyRenderedConfigOptions {
  /** Which box to write to. */
  target: RemoteTarget;
  /** Canonical remote path to write, e.g. `/etc/caddy/Caddyfile`. */
  path: string;
  /** The hook-rendered config content (delivered via stdin). */
  content: string;
  /**
   * Optional path prefix for Celilo's transactional backup and durable
   * last-render record. Defaults to `path`, producing `<path>.celilo-bak` and
   * `<path>.celilo-prev`. Set this outside daemon include directories whose
   * loaders parse every neighboring file (for example `/etc/dnsmasq.d`).
   */
  statePath?: string;
  /**
   * REQUIRED check run after the file is written — the config is never activated
   * (and is rolled back) unless it passes. `{path}` → the written path. Examples:
   * `caddy validate --config {path} --adapter caddyfile`, `unbound-checkconf`,
   * `iptables-restore --test < {path}`.
   */
  validate: string;
  /**
   * Activation command run after a passing validate. `{path}` → the written path.
   * Examples: `caddy reload --config {path} --force`, `systemctl reload unbound`,
   * `iptables-restore < {path}`.
   */
  apply: string;
  /** Injectable runner (default execRunner). */
  runner?: Runner;
  /** Per-command timeout. */
  timeoutMs?: number;
}

export function applyRenderedConfig(o: ApplyRenderedConfigOptions): RunResult {
  const runner = o.runner ?? execRunner;
  const q = shellEscape(o.path);
  const statePath = o.statePath ?? o.path;
  const bak = shellEscape(`${statePath}.celilo-bak`);
  const prev = shellEscape(`${statePath}.celilo-prev`);
  const legacyBak = shellEscape(`${o.path}.celilo-bak`);
  const legacyPrev = shellEscape(`${o.path}.celilo-prev`);
  const validate = o.validate.replaceAll('{path}', q);
  const apply = o.apply.replaceAll('{path}', q);
  // One-shot script: backup → write (stdin) → validate → apply, restoring the
  // backup if validate or apply fails so the live service never runs a broken
  // config. Explicit exit codes (no `set -e`) so each failure is attributable.
  const script = [
    `mkdir -p "$(dirname ${q})" 2>/dev/null || true`,
    `mkdir -p "$(dirname ${prev})" 2>/dev/null || true`,
    ...(statePath === o.path
      ? []
      : [
          // Migrate/remove artifacts written beside the managed file by older
          // Celilo versions. Include-directory daemons may parse those files,
          // so they must be gone before validation or activation.
          `if [ -f ${legacyPrev} ] && [ ! -f ${prev} ]; then cp -a ${legacyPrev} ${prev} 2>/dev/null || true; fi`,
          `rm -f ${legacyBak} ${legacyPrev}`,
        ]),
    `cp -a ${q} ${bak} 2>/dev/null || true`,
    `if ! cat > ${q}; then echo CELILO_WRITE_FAILED >&2; exit 2; fi`,
    `if ! { ${validate} ; }; then cp -a ${bak} ${q} 2>/dev/null || rm -f ${q}; echo CELILO_VALIDATE_FAILED >&2; exit 3; fi`,
    `if ! { ${apply} ; }; then cp -a ${bak} ${q} 2>/dev/null || true; echo CELILO_APPLY_FAILED >&2; exit 4; fi`,
    // Retain a copy of the render that JUST SUCCEEDED as `.celilo-prev`. A
    // caller that renders the COMPLETE config (the firewall's whole iptables
    // table) needs to know what IT last rendered, so it can tell a removal that
    // follows from a registry change from one it cannot explain — exact set
    // algebra rather than a heuristic (openspec/changes/firewall-converge-safety, D6).
    //
    // This retains the NEW content, not the replaced file. Retaining the
    // replaced one left `.celilo-prev` a generation stale: a rule authored by
    // render N is absent from it at render N+1, so withdrawing that rule read as
    // foreign state and the converge refused. Deploy-then-uninstall hit this
    // every time — `unexposeService` swallowed the refusal and the DNAT stayed
    // open (caught by modules/caddy/e2e/caddy-uninstall stage 2).
    //
    // With the new content retained, `persisted` and `previous` agree whenever
    // celilo wrote the file, and diverge exactly when something else did — which
    // is the state the check exists to catch.
    `cp -a ${q} ${prev} 2>/dev/null || true`,
    `rm -f ${bak}`,
    'echo CELILO_APPLY_OK',
  ].join('\n');
  return remoteExec(o.target, script, { input: o.content, timeoutMs: o.timeoutMs }, runner);
}

/** A journal query against a systemd unit on a system. */
export interface LogQuery {
  target: RemoteTarget;
  /** systemd unit whose journal to read, e.g. `caddy`. */
  unit: string;
  /** Only lines matching this pattern (fixed string by default; see `regex`). */
  grep?: string;
  /** Treat `grep` as an extended regex (`grep -E`) instead of a fixed string. */
  regex?: boolean;
  /** Case-insensitive match (`grep -i`). */
  ignoreCase?: boolean;
  /** journalctl `--since` window, e.g. `5 min ago`. */
  since?: string;
  runner?: Runner;
  timeoutMs?: number;
}

function grepClause(q: LogQuery): string {
  if (!q.grep) return '';
  const flags = `-${q.regex ? 'E' : 'F'}${q.ignoreCase ? 'i' : ''}`;
  return ` | grep ${flags} ${shellEscape(q.grep)}`;
}

/**
 * Read the last N lines of a systemd unit's journal (optionally grep-filtered).
 * Replaces hand-built `ssh … journalctl -u … | grep … | tail`. Read-only. The
 * text is returned in `stdout` — callers use it for diagnostics (e.g. caddy's
 * ACME failure attribution). A grep with no matches yields empty stdout.
 */
export function tailLog(q: LogQuery & { lines?: number }): RunResult {
  const runner = q.runner ?? execRunner;
  const since = q.since ? ` --since ${shellEscape(q.since)}` : '';
  const cmd = `journalctl -u ${q.unit} --no-pager -n ${q.lines ?? 50}${since}${grepClause(q)}`;
  return remoteExec(q.target, cmd, { timeoutMs: q.timeoutMs }, runner);
}

/**
 * Search a systemd unit's whole journal for lines matching `grep` (no tail
 * limit). Read-only; matching lines returned in `stdout` (empty if none).
 */
export function grepLog(q: LogQuery & { grep: string }): RunResult {
  const runner = q.runner ?? execRunner;
  const since = q.since ? ` --since ${shellEscape(q.since)}` : '';
  const cmd = `journalctl -u ${q.unit} --no-pager${since}${grepClause(q)}`;
  return remoteExec(q.target, cmd, { timeoutMs: q.timeoutMs }, runner);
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
