/**
 * §1.4 / §1.5 — the quick tier costs nothing and still catches what matters.
 *
 * The first test asserts on the commands actually SPAWNED, not on the absence
 * of findings. A rung that probed and discarded the result would pass the
 * weaker check while still waking the radio every minute forever — which is the
 * entire thing this tier exists to avoid.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULTS } from './config';
import {
  KNOWN_FLAGS,
  PROBING_RUNGS,
  QUICK_RUNGS,
  runReport,
  unknownFlags,
  wantsWatch,
} from './index';
import { type FakeResponse, fakeRunner } from './test-support';

const FIXTURES = join(import.meta.dir, '..', 'test-fixtures');
const fixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf-8');

/** The machine from the fixtures: a forgotten override and an overlay resolver. */
const MACHINE: Record<string, FakeResponse> = {
  'scutil --nc list': { stdout: fixture('scutil-nc-list.txt') },
  'scutil --dns': { stdout: fixture('scutil-dns.txt') },
  'netstat -rn': { stdout: fixture('netstat-rn.txt') },
  '-listnetworkserviceorder': { stdout: fixture('networksetup-serviceorder.txt') },
  'wg show': { stdout: fixture('wg-show-empty.txt') },
  '-getdnsservers Wi-Fi': { stdout: '192.0.2.151\n' },
  '-getdnsservers': { stdout: "There aren't any DNS Servers set on that service.\n" },
  'getsummary en0': { stdout: fixture('ipconfig-getsummary-en0.txt') },
  getsummary: { stdout: '' },
  ifconfig: { stdout: fixture('ifconfig-en0.txt') },
  arp: { stdout: fixture('arp-gateway.txt') },
  socketfilterfw: { stdout: fixture('socketfilterfw-enabled.txt') },
  pfctl: { code: 1, stderr: 'pfctl: /dev/pf: Permission denied' },
};

/** Anything that leaves this machine. */
const OFF_HOST = ['/sbin/ping', '/usr/bin/nc', '/usr/bin/dig', '/usr/bin/curl', '--remote'];

async function quickRun() {
  const runner = fakeRunner(MACHINE);
  const report = await runReport({ quick: true, run: runner, config: DEFAULTS });
  return { report, calls: runner.calls };
}

describe('§1.4 — the quick tier issues no off-host traffic', () => {
  test('NOTHING that leaves the machine is spawned', async () => {
    // Asserted on the commands, not on the findings. A rung that probed and
    // threw the result away would pass a findings-based check while still
    // costing exactly what this tier exists to avoid.
    const { calls } = await quickRun();
    const offending = calls.filter((c) => OFF_HOST.some((bin) => c.includes(bin)));
    expect(offending).toEqual([]);
  });

  test('it DOES spawn the local reads it needs', async () => {
    // The converse: a tier that spawned nothing would trivially pass the test
    // above while reporting nothing useful.
    const { calls } = await quickRun();
    expect(calls.some((c) => c.includes('scutil'))).toBe(true);
    expect(calls.some((c) => c.includes('ifconfig'))).toBe(true);
    expect(calls.some((c) => c.includes('/usr/sbin/arp'))).toBe(true);
  });

  test('the full run DOES probe — so the test above is not vacuous', async () => {
    const runner = fakeRunner(MACHINE);
    await runReport({ quick: false, run: runner, config: DEFAULTS });
    expect(runner.calls.some((c) => OFF_HOST.some((bin) => c.includes(bin)))).toBe(true);
  });
});

describe('the report names what it did not look at', () => {
  test('a quick run reports the probing rungs as NOT evaluated', async () => {
    const { report } = await quickRun();
    expect(report.quick).toBe(true);
    expect(report.rungsEvaluated).toEqual(QUICK_RUNGS);
    expect(report.rungsSkipped).toEqual(PROBING_RUNGS);
  });

  test('a full run skips nothing', async () => {
    const report = await runReport({
      quick: false,
      run: fakeRunner(MACHINE),
      config: DEFAULTS,
    });
    expect(report.quick).toBe(false);
    expect(report.rungsSkipped).toEqual([]);
  });

  test('no finding is emitted for a rung that did not run', async () => {
    const { report } = await quickRun();
    const skipped = ['resolution', 'transit', 'captive', 'app', 'fleet'];
    expect(report.findings.filter((f) => skipped.includes(f.rung))).toEqual([]);
  });
});

describe('§1.5 — the quick tier still catches every fault this tool has found', () => {
  test('a configured resolver DHCP did not offer', async () => {
    const { report } = await quickRun();
    const divergence = report.findings.find((f) => f.key.endsWith('/check:dhcp-divergence'));
    expect(divergence?.title).toContain('192.0.2.151');
  });

  test('an overlay-supplied resolver outranking the configured one', async () => {
    const { report } = await quickRun();
    const outranks = report.findings.find((f) => f.key.endsWith('/check:outranks-configured'));
    expect(outranks?.title).toContain('answers before the configured one');
  });

  test('which resolver will actually answer', async () => {
    const { report } = await quickRun();
    expect(report.findings.some((f) => f.key.endsWith('/check:precedence'))).toBe(true);
  });

  test('whether a VPN is up, and which profile', async () => {
    const { report } = await quickRun();
    expect(report.findings.some((f) => f.key === 'overlay:tunnels/check:up')).toBe(true);
  });

  test('the tunnel blind spot', async () => {
    const { report } = await quickRun();
    expect(report.findings.some((f) => f.key.endsWith('/check:inspectable'))).toBe(true);
  });

  test('and it still offers remediations', async () => {
    // A tier that could see a fault but not act on it would be half a menu bar.
    const { report } = await quickRun();
    expect(Object.keys(report.actions).length).toBeGreaterThan(0);
  });
});

describe('unknown flags are an error, not silence', () => {
  test('an unrecognised flag is reported', () => {
    expect(unknownFlags(['--bogus', '--json'])).toEqual(['--bogus']);
  });

  test('every known flag passes', () => {
    expect(unknownFlags([...KNOWN_FLAGS])).toEqual([]);
  });

  test('a positional argument is not mistaken for a flag', () => {
    // `ws remediate <key>` — the key must not trip the check.
    expect(unknownFlags(['remediate', 'resolver:Wi-Fi/check:dhcp-divergence'])).toEqual([]);
  });

  test('--menubar and --quick are known, so an old binary can be told apart', () => {
    // Silently ignoring them is what let a stale install run the full ladder
    // every minute while printing an unreadable menu.
    expect(unknownFlags(['--menubar'])).toEqual([]);
    expect(unknownFlags(['--quick'])).toEqual([]);
  });
});

/**
 * `watch` is the default, and the SwiftBar plugin is why that is delicate.
 *
 * The plugin runs `ws --menubar --quick` once a minute. If a report flag ever
 * stopped exempting itself from the TUI, every tick would try to raise an Ink
 * app against a pipe — and Ink without a TTY exits 0, so the menu would just
 * quietly go wrong once a minute with nothing anywhere reporting it.
 */
describe('watch is the default mode', () => {
  test('a bare `ws` wants the watch', () => {
    expect(wantsWatch([])).toBe(true);
  });

  test('`ws watch` still wants the watch', () => {
    expect(wantsWatch(['watch'])).toBe(true);
  });

  test('`ws report` opts back out to the static report', () => {
    expect(wantsWatch(['report'])).toBe(false);
  });

  test('every report flag suppresses the TUI', () => {
    for (const flag of ['--json', '--menubar', '--quick']) {
      expect(wantsWatch([flag])).toBe(false);
    }
  });

  test("the SwiftBar plugin's exact argv never opens the TUI", () => {
    expect(wantsWatch(['--menubar', '--quick'])).toBe(false);
  });

  test('`report` is a known command, so it is not rejected as unknown', () => {
    expect(unknownFlags(['report'])).toEqual([]);
  });
});
