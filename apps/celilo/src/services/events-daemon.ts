/**
 * Generate and install / uninstall a supervisor unit for the SQLite
 * event-bus dispatcher. Linux gets a systemd unit; macOS gets a
 * launchd plist. The command WRITES the unit file but never touches
 * the supervisor state — the operator (or the celilo-mgmt Ansible
 * role) runs the enable/bootstrap steps themselves so the effect is
 * visible.
 *
 * Two scopes (designs/DISPATCHER_DAEMON_AND_TIMER_EVENTS.md A1):
 *   - `user` (default): per-user unit under $HOME — dev-laptop shape.
 *     Dies with the login session unless lingering is enabled.
 *   - `system`: /etc/systemd/system unit (Linux) or a root-owned
 *     /Library/LaunchDaemons plist (macOS) — the management-plane
 *     shape; survives logout and reboot. The unit pins an explicit
 *     run-as user (the celilo state-dir owner) so every handler
 *     subprocess the dispatcher spawns stays signalable by that user
 *     (ISS-0068 / A1b).
 *
 * Why split write-vs-enable: a celilo command silently flipping
 * systemd state would be hard to reason about during incidents. Pure
 * file-on-disk + printed next-steps keeps the operational surface
 * predictable.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, platform as nodePlatform, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { getEventBusPath } from '../config/paths';

export type SupervisorPlatform = 'linux' | 'darwin';
export type SupervisorScope = 'user' | 'system';

export interface InstallDaemonOptions {
  celiloPath?: string;
  pollMs?: number;
  concurrency?: number;
  /** Unit scope. Defaults to `user`. */
  scope?: SupervisorScope;
  /**
   * Run-as user for system-scope units. Defaults to the owner of the
   * bus DB's directory (the celilo state dir) — `celilo` on a
   * deb-bootstrapped box, root on a local install. Ignored for user
   * scope (user units already run as their owner).
   */
  runAsUser?: string;
  /** Override platform detection. Mainly for tests. */
  platform?: SupervisorPlatform;
  /** Override the bus DB path. Defaults to celilo's getEventBusPath(). */
  busDbPath?: string;
  /** Override the home directory used to compute install paths. */
  home?: string;
}

export interface InstallDaemonResult {
  platform: SupervisorPlatform;
  scope: SupervisorScope;
  unitPath: string;
  unitContent: string;
  celiloPath: string;
  busDbPath: string;
  /** Explicit run-as user for system scope; undefined for user scope. */
  runAsUser?: string;
  nextSteps: string[];
}

export interface UninstallDaemonResult {
  platform: SupervisorPlatform;
  scope: SupervisorScope;
  unitPath: string;
  removed: boolean;
  nextSteps: string[];
}

const SYSTEMD_UNIT_NAME = 'celilo-events.service';
const LAUNCHD_LABEL = 'com.celilo.events';

/**
 * Map a node `process.platform` to one of the supported supervisor
 * platforms. We don't ship Windows or BSD support for v1.
 */
export function detectPlatform(): SupervisorPlatform {
  const p = nodePlatform();
  if (p === 'linux') return 'linux';
  if (p === 'darwin') return 'darwin';
  throw new Error(
    `celilo events daemon: unsupported platform "${p}". Only linux (systemd) and darwin (launchd) are supported in v1.`,
  );
}

/**
 * Resolve where to write the unit file for a given platform + scope.
 * `home` only matters for user scope; system paths are fixed.
 */
export function getDaemonUnitPath(
  platform: SupervisorPlatform,
  home: string,
  scope: SupervisorScope = 'user',
): string {
  if (platform === 'linux') {
    return scope === 'system'
      ? join('/etc/systemd/system', SYSTEMD_UNIT_NAME)
      : join(home, '.config', 'systemd', 'user', SYSTEMD_UNIT_NAME);
  }
  return scope === 'system'
    ? join('/Library/LaunchDaemons', `${LAUNCHD_LABEL}.plist`)
    : join(home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
}

/**
 * Find the celilo executable. Priority:
 *   1. Explicit override
 *   2. Bun.which('celilo')
 *   3. error
 *
 * The unit file needs an absolute path because systemd does not resolve
 * PATH for ExecStart and launchd is similarly literal.
 */
export function resolveCeliloPath(override?: string): string {
  if (override) {
    if (!existsSync(override)) {
      throw new Error(`celilo events daemon: --celilo-path "${override}" does not exist`);
    }
    return override;
  }
  // Bun.which returns null when not found.
  const found = (Bun as unknown as { which: (cmd: string) => string | null }).which('celilo');
  if (!found) {
    throw new Error(
      'celilo events daemon: could not find `celilo` on PATH. Install it globally (`bun add -g @celilo/cli`) or pass --celilo-path <path>.',
    );
  }
  return found;
}

/**
 * Run-as user for a system-scope unit: the owner of the celilo state
 * dir (the bus DB's directory). Falls back to the current user when
 * the dir doesn't exist yet or the uid can't be resolved to a name —
 * a fresh dev box where nothing has been bootstrapped.
 */
export function resolveRunAsUser(busDbPath: string, override?: string): string {
  if (override) return override;
  try {
    const ownerUid = statSync(dirname(busDbPath)).uid;
    if (ownerUid === process.getuid?.()) return userInfo().username;
    const name = execFileSync('id', ['-nu', String(ownerUid)], { encoding: 'utf-8' }).trim();
    if (name) return name;
  } catch {
    // State dir missing or uid unresolvable — fall through.
  }
  return userInfo().username;
}

interface UnitInputs {
  celiloPath: string;
  busDbPath: string;
  pollMs: number;
  concurrency: number;
  home: string;
  scope: SupervisorScope;
  /** Required for system scope; ignored for user scope. */
  runAsUser?: string;
}

export function renderSystemdUnit(input: UnitInputs): string {
  const userLine = input.scope === 'system' && input.runAsUser ? `User=${input.runAsUser}\n` : '';
  const journalHint =
    input.scope === 'system'
      ? `journalctl -u ${SYSTEMD_UNIT_NAME}`
      : `journalctl --user -u ${SYSTEMD_UNIT_NAME}`;
  return `[Unit]
Description=Celilo SQLite Event Bus Dispatcher
Documentation=https://github.com/psbanka/infra/blob/main/openspec/specs/event-bus/spec.md
After=network.target

[Service]
Type=simple
${userLine}ExecStart=${input.celiloPath} events run --poll-ms ${input.pollMs} --concurrency ${input.concurrency}
Restart=on-failure
RestartSec=10s
Environment=EVENT_BUS_DB=${input.busDbPath}
# stdout/stderr are captured by ${journalHint}.
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=${input.scope === 'system' ? 'multi-user.target' : 'default.target'}
`;
}

export function renderLaunchdPlist(input: UnitInputs): string {
  // System daemons log under /Library/Logs (no $HOME at boot); user
  // agents under the user's Library/Logs. Indentation matters very
  // little to launchd but we want it readable when an operator opens
  // the file manually to debug.
  const logDir = input.scope === 'system' ? '/Library/Logs' : join(input.home, 'Library', 'Logs');
  const userNameBlock =
    input.scope === 'system' && input.runAsUser
      ? `  <key>UserName</key>\n  <string>${input.runAsUser}</string>\n`
      : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
${userNameBlock}  <key>ProgramArguments</key>
  <array>
    <string>${input.celiloPath}</string>
    <string>events</string>
    <string>run</string>
    <string>--poll-ms</string>
    <string>${input.pollMs}</string>
    <string>--concurrency</string>
    <string>${input.concurrency}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>EVENT_BUS_DB</key>
    <string>${input.busDbPath}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${join(logDir, 'celilo-events.out.log')}</string>
  <key>StandardErrorPath</key>
  <string>${join(logDir, 'celilo-events.err.log')}</string>
</dict>
</plist>
`;
}

function nextStepsFor(
  platform: SupervisorPlatform,
  scope: SupervisorScope,
  unitPath: string,
): string[] {
  if (platform === 'linux') {
    return scope === 'system'
      ? [
          'Reload systemd:  sudo systemctl daemon-reload',
          `Enable + start:  sudo systemctl enable --now ${SYSTEMD_UNIT_NAME}`,
          `Tail logs:       journalctl -u ${SYSTEMD_UNIT_NAME} -f`,
          `Status:          systemctl status ${SYSTEMD_UNIT_NAME}`,
        ]
      : [
          'Reload systemd:  systemctl --user daemon-reload',
          `Enable + start:  systemctl --user enable --now ${SYSTEMD_UNIT_NAME}`,
          `Tail logs:       journalctl --user -u ${SYSTEMD_UNIT_NAME} -f`,
          `Status:          systemctl --user status ${SYSTEMD_UNIT_NAME}`,
        ];
  }
  return scope === 'system'
    ? [
        `Load + start:    sudo launchctl bootstrap system ${unitPath}`,
        'Tail stdout:     tail -f /Library/Logs/celilo-events.out.log',
        'Tail stderr:     tail -f /Library/Logs/celilo-events.err.log',
        `Status:          sudo launchctl print system/${LAUNCHD_LABEL}`,
      ]
    : [
        `Load + start:    launchctl load -w ${unitPath}`,
        'Tail stdout:     tail -f ~/Library/Logs/celilo-events.out.log',
        'Tail stderr:     tail -f ~/Library/Logs/celilo-events.err.log',
        `Status:          launchctl list | grep ${LAUNCHD_LABEL}`,
      ];
}

/**
 * Resolve everything an install would do — platform, paths, run-as
 * user, rendered unit content — WITHOUT writing anything. This is the
 * single renderer behind both `installDaemon` and the CLI's `--print`
 * mode, which the celilo-mgmt Ansible role uses: the deb wrapper drops
 * to the unprivileged celilo user, so the role renders via `--print`
 * and performs the root-owned write itself with `copy:`.
 */
export function planDaemonInstall(opts: InstallDaemonOptions = {}): InstallDaemonResult {
  const platform = opts.platform ?? detectPlatform();
  const scope = opts.scope ?? 'user';
  const home = opts.home ?? homedir();
  const celiloPath = resolveCeliloPath(opts.celiloPath);
  const busDbPath = opts.busDbPath ?? getEventBusPath();
  const pollMs = opts.pollMs ?? 1000;
  const concurrency = opts.concurrency ?? 4;
  const runAsUser = scope === 'system' ? resolveRunAsUser(busDbPath, opts.runAsUser) : undefined;

  const unitPath = getDaemonUnitPath(platform, home, scope);
  const unitInputs: UnitInputs = {
    celiloPath,
    busDbPath,
    pollMs,
    concurrency,
    home,
    scope,
    runAsUser,
  };
  const unitContent =
    platform === 'linux' ? renderSystemdUnit(unitInputs) : renderLaunchdPlist(unitInputs);

  return {
    platform,
    scope,
    unitPath,
    unitContent,
    celiloPath,
    busDbPath,
    runAsUser,
    nextSteps: nextStepsFor(platform, scope, unitPath),
  };
}

/**
 * Write the supervisor unit file. Idempotent: rewrites if present.
 * Returns the path written + the operator-facing next steps.
 *
 * System scope writes root-owned paths (/etc/systemd/system,
 * /Library/LaunchDaemons) — run as root or the write fails loudly.
 */
export function installDaemon(opts: InstallDaemonOptions = {}): InstallDaemonResult {
  const plan = planDaemonInstall(opts);
  mkdirSync(dirname(plan.unitPath), { recursive: true });
  writeFileSync(plan.unitPath, plan.unitContent, { mode: 0o644 });
  return plan;
}

export function uninstallDaemon(
  opts: { platform?: SupervisorPlatform; scope?: SupervisorScope; home?: string } = {},
): UninstallDaemonResult {
  const platform = opts.platform ?? detectPlatform();
  const scope = opts.scope ?? 'user';
  const home = opts.home ?? homedir();
  const unitPath = getDaemonUnitPath(platform, home, scope);

  let removed = false;
  if (existsSync(unitPath)) {
    unlinkSync(unitPath);
    removed = true;
  }

  let nextSteps: string[];
  if (!removed) {
    nextSteps =
      platform === 'linux'
        ? ['No unit file present; nothing to clean up.']
        : ['No plist present; nothing to clean up.'];
  } else if (platform === 'linux') {
    nextSteps =
      scope === 'system'
        ? [
            `Disable + stop:  sudo systemctl disable --now ${SYSTEMD_UNIT_NAME}`,
            'Reload systemd:  sudo systemctl daemon-reload',
          ]
        : [
            `Disable + stop:  systemctl --user disable --now ${SYSTEMD_UNIT_NAME}`,
            'Reload systemd:  systemctl --user daemon-reload',
          ];
  } else {
    nextSteps =
      scope === 'system'
        ? [`Unload:          sudo launchctl bootout system/${LAUNCHD_LABEL}`]
        : [`Unload:          launchctl unload ${unitPath}`];
  }

  return { platform, scope, unitPath, removed, nextSteps };
}

export function readInstalledUnit(
  opts: { platform?: SupervisorPlatform; scope?: SupervisorScope; home?: string } = {},
): { exists: true; path: string; content: string } | { exists: false; path: string } {
  const platform = opts.platform ?? detectPlatform();
  const scope = opts.scope ?? 'user';
  const home = opts.home ?? homedir();
  const unitPath = getDaemonUnitPath(platform, home, scope);
  if (!existsSync(unitPath)) return { exists: false, path: unitPath };
  return { exists: true, path: unitPath, content: readFileSync(unitPath, 'utf-8') };
}
