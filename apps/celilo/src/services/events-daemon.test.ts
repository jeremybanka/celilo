import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getDaemonUnitPath,
  installDaemon,
  readInstalledUnit,
  renderLaunchdPlist,
  renderSystemdUnit,
  resolveRunAsUser,
  uninstallDaemon,
} from './events-daemon';

describe('renderSystemdUnit', () => {
  it('produces a unit with the expected ExecStart and Environment lines', () => {
    const out = renderSystemdUnit({
      celiloPath: '/usr/local/bin/celilo',
      busDbPath: '/var/lib/celilo/events.db',
      pollMs: 1000,
      concurrency: 4,
      home: '/home/op',
      scope: 'user',
    });
    expect(out).toContain(
      'ExecStart=/usr/local/bin/celilo events run --poll-ms 1000 --concurrency 4',
    );
    expect(out).toContain('Environment=EVENT_BUS_DB=/var/lib/celilo/events.db');
    expect(out).toContain('Restart=on-failure');
    expect(out).toContain('WantedBy=default.target');
    expect(out).not.toContain('User=');
  });

  it('honors --poll-ms and --concurrency overrides', () => {
    const out = renderSystemdUnit({
      celiloPath: '/c',
      busDbPath: '/db',
      pollMs: 250,
      concurrency: 8,
      home: '/h',
      scope: 'user',
    });
    expect(out).toContain('--poll-ms 250 --concurrency 8');
  });

  it('system scope sets explicit User= and multi-user.target', () => {
    const out = renderSystemdUnit({
      celiloPath: '/usr/local/bin/celilo',
      busDbPath: '/var/celilo/events.db',
      pollMs: 1000,
      concurrency: 4,
      home: '/root',
      scope: 'system',
      runAsUser: 'celilo',
    });
    expect(out).toContain('User=celilo');
    expect(out).toContain('WantedBy=multi-user.target');
    expect(out).toContain('journalctl -u celilo-events.service');
    expect(out).not.toContain('journalctl --user');
  });
});

describe('renderLaunchdPlist', () => {
  it('puts log files under the user Library/Logs', () => {
    const out = renderLaunchdPlist({
      celiloPath: '/c',
      busDbPath: '/db',
      pollMs: 1000,
      concurrency: 4,
      home: '/Users/op',
      scope: 'user',
    });
    expect(out).toContain('<string>/Users/op/Library/Logs/celilo-events.out.log</string>');
    expect(out).toContain('<string>/Users/op/Library/Logs/celilo-events.err.log</string>');
    expect(out).toContain('<key>Label</key>');
    expect(out).toContain('<string>com.celilo.events</string>');
    expect(out).toContain('<key>RunAtLoad</key>');
    expect(out).toContain('<key>KeepAlive</key>');
    expect(out).not.toContain('<key>UserName</key>');
  });

  it('system scope sets UserName and logs under /Library/Logs', () => {
    const out = renderLaunchdPlist({
      celiloPath: '/c',
      busDbPath: '/db',
      pollMs: 1000,
      concurrency: 4,
      home: '/Users/op',
      scope: 'system',
      runAsUser: 'celilo',
    });
    expect(out).toContain('<key>UserName</key>');
    expect(out).toContain('<string>celilo</string>');
    expect(out).toContain('<string>/Library/Logs/celilo-events.out.log</string>');
    expect(out).toContain('<string>/Library/Logs/celilo-events.err.log</string>');
    expect(out).not.toContain('/Users/op/Library/Logs');
  });
});

describe('getDaemonUnitPath', () => {
  it('returns the systemd user path on linux', () => {
    expect(getDaemonUnitPath('linux', '/home/op')).toBe(
      '/home/op/.config/systemd/user/celilo-events.service',
    );
  });
  it('returns the LaunchAgents path on darwin', () => {
    expect(getDaemonUnitPath('darwin', '/Users/op')).toBe(
      '/Users/op/Library/LaunchAgents/com.celilo.events.plist',
    );
  });
  it('returns the system paths for system scope', () => {
    expect(getDaemonUnitPath('linux', '/home/op', 'system')).toBe(
      '/etc/systemd/system/celilo-events.service',
    );
    expect(getDaemonUnitPath('darwin', '/Users/op', 'system')).toBe(
      '/Library/LaunchDaemons/com.celilo.events.plist',
    );
  });
});

describe('resolveRunAsUser', () => {
  it('honors an explicit override', () => {
    expect(resolveRunAsUser('/var/celilo/events.db', 'celilo')).toBe('celilo');
  });
  it('falls back to the current user when the state dir is missing', () => {
    const me = resolveRunAsUser('/no/such/dir/events.db');
    expect(me.length).toBeGreaterThan(0);
  });
});

describe('installDaemon / uninstallDaemon roundtrip', () => {
  let dir: string;
  let celiloPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'daemon-test-'));
    celiloPath = join(dir, 'fake-celilo');
    // Touch a fake celilo executable so resolveCeliloPath via override is happy.
    writeFileSync(celiloPath, '#!/bin/sh\nexit 0\n');
    chmodSync(celiloPath, 0o755);
  });
  afterEach(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it('writes a systemd unit and uninstall removes it', () => {
    const home = join(dir, 'home');
    const installed = installDaemon({
      platform: 'linux',
      home,
      celiloPath,
      busDbPath: '/var/lib/celilo/events.db',
    });
    expect(existsSync(installed.unitPath)).toBe(true);
    expect(installed.scope).toBe('user');
    expect(installed.runAsUser).toBeUndefined();
    expect(installed.unitPath).toBe(join(home, '.config/systemd/user/celilo-events.service'));
    expect(installed.nextSteps[0]).toContain('systemctl --user daemon-reload');

    const removed = uninstallDaemon({ platform: 'linux', home });
    expect(removed.removed).toBe(true);
    expect(existsSync(installed.unitPath)).toBe(false);
  });

  it('writes a launchd plist and uninstall removes it', () => {
    const home = join(dir, 'home');
    const installed = installDaemon({
      platform: 'darwin',
      home,
      celiloPath,
      busDbPath: '/Users/op/celilo/events.db',
    });
    expect(existsSync(installed.unitPath)).toBe(true);
    expect(installed.unitPath).toBe(join(home, 'Library/LaunchAgents/com.celilo.events.plist'));
    expect(readFileSync(installed.unitPath, 'utf-8')).toContain('com.celilo.events');
    expect(installed.nextSteps[0]).toContain('launchctl load');

    const removed = uninstallDaemon({ platform: 'darwin', home });
    expect(removed.removed).toBe(true);
  });

  it('install is idempotent — second call overwrites with new content', () => {
    const home = join(dir, 'home');
    installDaemon({
      platform: 'linux',
      home,
      celiloPath,
      busDbPath: '/db1',
      pollMs: 1000,
    });
    const second = installDaemon({
      platform: 'linux',
      home,
      celiloPath,
      busDbPath: '/db2',
      pollMs: 500,
    });
    const written = readFileSync(second.unitPath, 'utf-8');
    expect(written).toContain('EVENT_BUS_DB=/db2');
    expect(written).toContain('--poll-ms 500');
    expect(written).not.toContain('EVENT_BUS_DB=/db1');
  });

  it('uninstall on a missing unit reports not-removed', () => {
    const home = join(dir, 'home');
    const result = uninstallDaemon({ platform: 'linux', home });
    expect(result.removed).toBe(false);
    expect(result.nextSteps[0]).toContain('nothing to clean up');
  });

  it('readInstalledUnit returns content when present, exists:false when not', () => {
    const home = join(dir, 'home');
    const before = readInstalledUnit({ platform: 'linux', home });
    expect(before.exists).toBe(false);

    installDaemon({
      platform: 'linux',
      home,
      celiloPath,
      busDbPath: '/db',
    });
    const after = readInstalledUnit({ platform: 'linux', home });
    expect(after.exists).toBe(true);
    if (after.exists) {
      expect(after.content).toContain('events run');
    }
  });

  it('rejects --celilo-path overrides that do not exist', () => {
    expect(() =>
      installDaemon({
        platform: 'linux',
        home: join(dir, 'home'),
        celiloPath: '/no/such/celilo',
        busDbPath: '/db',
      }),
    ).toThrow(/does not exist/);
  });
});
