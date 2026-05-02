/**
 * Generate and install / uninstall a per-user supervisor unit for the
 * SQLite event-bus dispatcher. Linux gets a systemd user unit; macOS
 * gets a launchd plist. The command WRITES the unit file but never
 * touches the supervisor state — the operator runs `systemctl --user
 * enable --now celilo-events` (or `launchctl load`) themselves so the
 * effect is visible.
 *
 * Why split write-vs-enable: a celilo command silently flipping
 * systemd state would be hard to reason about during incidents. Pure
 * file-on-disk + printed next-steps keeps the operational surface
 * predictable.
 */

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, platform as nodePlatform } from 'node:os';
import { dirname, join } from 'node:path';
import { getEventBusPath } from '../config/paths';

export type SupervisorPlatform = 'linux' | 'darwin';

export interface InstallDaemonOptions {
  celiloPath?: string;
  pollMs?: number;
  concurrency?: number;
  /** Override platform detection. Mainly for tests. */
  platform?: SupervisorPlatform;
  /** Override the bus DB path. Defaults to celilo's getEventBusPath(). */
  busDbPath?: string;
  /** Override the home directory used to compute install paths. */
  home?: string;
}

export interface InstallDaemonResult {
  platform: SupervisorPlatform;
  unitPath: string;
  unitContent: string;
  celiloPath: string;
  busDbPath: string;
  nextSteps: string[];
}

export interface UninstallDaemonResult {
  platform: SupervisorPlatform;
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
    `celilo events daemon: unsupported platform "${p}". Only linux (systemd user) and darwin (launchd) are supported in v1.`,
  );
}

/**
 * Resolve where to write the unit file for a given platform + user.
 * User-mode locations only; system-wide is opt-in for a future phase.
 */
export function getDaemonUnitPath(platform: SupervisorPlatform, home: string): string {
  if (platform === 'linux') {
    return join(home, '.config', 'systemd', 'user', SYSTEMD_UNIT_NAME);
  }
  return join(home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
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

interface UnitInputs {
  celiloPath: string;
  busDbPath: string;
  pollMs: number;
  concurrency: number;
  home: string;
}

export function renderSystemdUnit(input: UnitInputs): string {
  return `[Unit]
Description=Celilo SQLite Event Bus Dispatcher
Documentation=https://github.com/psbanka/infra/blob/main/design/SQLITE_EVENT_BUS.md
After=network.target

[Service]
Type=simple
ExecStart=${input.celiloPath} events run --poll-ms ${input.pollMs} --concurrency ${input.concurrency}
Restart=on-failure
RestartSec=10s
Environment=CELILO_EVENT_BUS_PATH=${input.busDbPath}
# stdout/stderr are captured by journalctl --user -u celilo-events.service.
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=default.target
`;
}

export function renderLaunchdPlist(input: UnitInputs): string {
  const logDir = join(input.home, 'Library', 'Logs');
  // Indentation matters very little to launchd but we want it readable
  // when an operator opens the file manually to debug.
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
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
    <key>CELILO_EVENT_BUS_PATH</key>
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

/**
 * Write the supervisor unit file. Idempotent: rewrites if present.
 * Returns the path written + the operator-facing next steps.
 */
export function installDaemon(opts: InstallDaemonOptions = {}): InstallDaemonResult {
  const platform = opts.platform ?? detectPlatform();
  const home = opts.home ?? homedir();
  const celiloPath = resolveCeliloPath(opts.celiloPath);
  const busDbPath = opts.busDbPath ?? getEventBusPath();
  const pollMs = opts.pollMs ?? 1000;
  const concurrency = opts.concurrency ?? 4;

  const unitPath = getDaemonUnitPath(platform, home);
  const unitInputs: UnitInputs = { celiloPath, busDbPath, pollMs, concurrency, home };
  const unitContent =
    platform === 'linux' ? renderSystemdUnit(unitInputs) : renderLaunchdPlist(unitInputs);

  mkdirSync(dirname(unitPath), { recursive: true });
  writeFileSync(unitPath, unitContent, { mode: 0o644 });

  const nextSteps =
    platform === 'linux'
      ? [
          'Reload systemd:  systemctl --user daemon-reload',
          `Enable + start:  systemctl --user enable --now ${SYSTEMD_UNIT_NAME}`,
          `Tail logs:       journalctl --user -u ${SYSTEMD_UNIT_NAME} -f`,
          `Status:          systemctl --user status ${SYSTEMD_UNIT_NAME}`,
        ]
      : [
          `Load + start:    launchctl load -w ${unitPath}`,
          'Tail stdout:     tail -f ~/Library/Logs/celilo-events.out.log',
          'Tail stderr:     tail -f ~/Library/Logs/celilo-events.err.log',
          `Status:          launchctl list | grep ${LAUNCHD_LABEL}`,
        ];

  return { platform, unitPath, unitContent, celiloPath, busDbPath, nextSteps };
}

export function uninstallDaemon(
  opts: { platform?: SupervisorPlatform; home?: string } = {},
): UninstallDaemonResult {
  const platform = opts.platform ?? detectPlatform();
  const home = opts.home ?? homedir();
  const unitPath = getDaemonUnitPath(platform, home);

  let removed = false;
  if (existsSync(unitPath)) {
    unlinkSync(unitPath);
    removed = true;
  }

  const nextSteps =
    platform === 'linux'
      ? removed
        ? [
            `Disable + stop:  systemctl --user disable --now ${SYSTEMD_UNIT_NAME}`,
            'Reload systemd:  systemctl --user daemon-reload',
          ]
        : ['No unit file present; nothing to clean up.']
      : removed
        ? [`Unload:          launchctl unload ${unitPath}`]
        : ['No plist present; nothing to clean up.'];

  return { platform, unitPath, removed, nextSteps };
}

export function readInstalledUnit(
  opts: { platform?: SupervisorPlatform; home?: string } = {},
): { exists: true; path: string; content: string } | { exists: false; path: string } {
  const platform = opts.platform ?? detectPlatform();
  const home = opts.home ?? homedir();
  const unitPath = getDaemonUnitPath(platform, home);
  if (!existsSync(unitPath)) return { exists: false, path: unitPath };
  return { exists: true, path: unitPath, content: readFileSync(unitPath, 'utf-8') };
}
