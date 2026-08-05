/**
 * §5.1 / §5.3 — the grace window is fed by the TICK, not by the operator.
 *
 * A fault is not actionable until it has persisted for the grace window, so
 * that a Wi-Fi roam or a DHCP renew is not reported as something to fix. That
 * rule is only useful if something is *observing* while nobody is looking: if
 * the window started when the operator first ran `ws`, then every fault would
 * be freshly-seen at the exact moment they went looking for it, and the tool
 * would say "too early to tell" about a fault that had been there for an hour.
 *
 * The menu bar's per-minute tick is that observer, and it is the SAME
 * `runReport` — so what this file has to prove is that a tick's observation
 * persists and accumulates: `firstSeen` is set by the first tick and is not
 * reset by later ones, and the fault matures into `actionable` with no
 * interactive run anywhere in the sequence.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULTS } from './config';
import { runReport } from './index';
import { defaultStorePath } from './store';
import { type FakeResponse, fakeRunner } from './test-support';

const FIXTURES = join(import.meta.dir, '..', 'test-fixtures');
const fixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf-8');

/** A machine with the carrier down — an unsuppressed fault, from local state. */
const BROKEN: Record<string, FakeResponse> = {
  'scutil --nc list': { stdout: fixture('scutil-nc-list.txt') },
  'scutil --dns': { stdout: fixture('scutil-dns.txt') },
  'netstat -rn': { stdout: fixture('netstat-rn.txt') },
  '-listnetworkserviceorder': { stdout: fixture('networksetup-serviceorder.txt') },
  'wg show': { stdout: fixture('wg-show-empty.txt') },
  '-getdnsservers': { stdout: "There aren't any DNS Servers set on that service.\n" },
  'getsummary en0': { stdout: fixture('ipconfig-getsummary-en0.txt') },
  getsummary: { stdout: '' },
  ifconfig: { stdout: fixture('ifconfig-en0-down.txt') },
  arp: { stdout: fixture('arp-incomplete.txt') },
  socketfilterfw: { stdout: fixture('socketfilterfw-enabled.txt') },
  pfctl: { code: 1, stderr: 'pfctl: /dev/pf: Permission denied' },
};

const FAULT_KEY = 'link:en0/check:carrier';

/** Short enough to elapse inside a test, long enough not to race the run. */
const GRACE_MS = 150;

let stateDir: string;
let previousStateDir: string | undefined;

beforeEach(() => {
  previousStateDir = process.env.WELLSPRING_STATE_DIR;
  stateDir = mkdtempSync(join(tmpdir(), 'wellspring-observation-'));
  process.env.WELLSPRING_STATE_DIR = stateDir;
});

afterEach(() => {
  process.env.WELLSPRING_STATE_DIR = previousStateDir;
  rmSync(stateDir, { recursive: true, force: true });
});

/** Exactly what the SwiftBar plugin runs on its schedule. Nobody is watching. */
async function tick() {
  return runReport({
    quick: true,
    run: fakeRunner(BROKEN),
    config: { ...DEFAULTS, graceWindowMs: GRACE_MS },
  });
}

const storedFirstSeen = (key: string): number | undefined => {
  const store = JSON.parse(readFileSync(defaultStorePath(), 'utf-8'));
  return store.findings[key]?.firstSeen;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('§5.1 — a scheduled tick records what it saw', () => {
  test('the first tick writes the fault into the store', async () => {
    const report = await tick();
    expect(report.findings.find((f) => f.key === FAULT_KEY)?.severity).toBe('fault');
    expect(storedFirstSeen(FAULT_KEY)).toBeGreaterThan(0);
    // Into the isolated store, not the operator's.
    expect(defaultStorePath().startsWith(stateDir)).toBe(true);
  });

  test('a later tick does NOT restart the window it is measuring', async () => {
    // The whole mechanism depends on this: if each observation reset
    // `firstSeen`, a fault seen every minute for a day would be permanently
    // "too recent to act on".
    await tick();
    const first = storedFirstSeen(FAULT_KEY);
    await wait(30);
    await tick();
    expect(storedFirstSeen(FAULT_KEY)).toBe(first as number);
  });
});

describe('§5.3 — a fault matures with no operator present', () => {
  test('not actionable when first seen, actionable once the window has passed', async () => {
    const first = await tick();
    expect(first.findings.find((f) => f.key === FAULT_KEY)?.actionable).toBe(false);

    await wait(GRACE_MS + 50);

    const later = await tick();
    expect(later.findings.find((f) => f.key === FAULT_KEY)?.actionable).toBe(true);
    // Nothing interactive ran: both evaluations above are the plugin's tick.
    expect(later.quick).toBe(true);
  });

  test('an operator arriving after the window sees it ALREADY actionable', async () => {
    // The point of §5.1, stated from the operator's side. Their first run is
    // the second observation, so the window has already been running.
    await tick();
    await wait(GRACE_MS + 50);

    const interactive = await runReport({
      quick: true,
      run: fakeRunner(BROKEN),
      config: { ...DEFAULTS, graceWindowMs: GRACE_MS },
    });
    expect(interactive.findings.find((f) => f.key === FAULT_KEY)?.actionable).toBe(true);
  });

  test('a suppressed fault never becomes actionable, however long it persists', async () => {
    // Grace is about age; suppression is about blame. A gateway fault explained
    // by a dead carrier must not become "the thing to fix" by waiting.
    await tick();
    await wait(GRACE_MS + 50);
    const report = await tick();
    const suppressed = report.findings.filter((f) => f.suppressedBy !== null);
    expect(suppressed.length).toBeGreaterThan(0);
    for (const f of suppressed) expect(f.actionable).toBe(false);
  });
});
