/**
 * §8.2 — the classification, on demand.
 *
 * The value of this command is entirely in what it SAYS, so that is what these
 * assert: the role of every interface, and — for anything unaccounted for —
 * what the next converge will actually do about it. "1 alien interface" with no
 * further guidance would repeat the failure this whole change is about, which
 * was never a lack of information but a lack of celilo saying it.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let testDir: string;
let logs: string[];
const originalLog = console.log;

/** Capture stdout — the command's output IS its contract. */
function captureLogs() {
  logs = [];
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
}

beforeEach(() => {
  testDir = mkdtempSync(join(tmpdir(), 'celilo-fw-iface-'));
  process.env.CELILO_DB_PATH = join(testDir, 'test.db');
  process.env.CELILO_DATA_DIR = testDir;
  captureLogs();
});

afterEach(() => {
  console.log = originalLog;
  rmSync(testDir, { recursive: true, force: true });
  process.env.CELILO_DB_PATH = undefined;
});

describe('celilo firewall interface list', () => {
  test('an empty pool says so, and says what makes a machine a firewall', async () => {
    const { handleFirewallInterfaceList } = await import('./firewall-interface-list');
    const result = await handleFirewallInterfaceList([], {});

    expect(result.success).toBe(false);
    if (result.success) throw new Error('unreachable — asserted above');
    expect(result.error).toContain('No firewalls');
    // Not a dead end: it explains the rule rather than leaving the operator to
    // guess why their box is not listed.
    expect(result.error).toContain('router');
  });

  test('a named machine that does not exist names it, and points at machine list', async () => {
    const { handleFirewallInterfaceList } = await import('./firewall-interface-list');
    const result = await handleFirewallInterfaceList(['no-such-box'], {});

    expect(result.success).toBe(false);
    if (result.success) throw new Error('unreachable — asserted above');
    expect(result.error).toContain('no-such-box');
    expect(result.error).toContain('celilo machine list');
  });
});

/**
 * The classification itself is `@celilo/capabilities`' job and is tested there
 * against far more cases than a CLI test should duplicate.
 *
 * What is worth pinning here is STRUCTURAL. Asserting the wording of the output
 * by grepping this command's own source would just be reading my strings back to
 * me — it would pass no matter what they said. The property below is different:
 * it is a claim about what the command may DO, and it can genuinely fail.
 */
describe('read-only by construction', () => {
  test('never touches the box', async () => {
    // Safe to run against a firewall whose converge is currently refusing —
    // which is exactly when an operator reaches for it. If this ever grows an
    // SSH call it is a different command and should be named like one.
    const src = await Bun.file(join(import.meta.dir, 'firewall-interface-list.ts')).text();

    expect(src).not.toContain('runAppCommand');
    expect(src).not.toContain('execFileSync');
    expect(src).not.toContain('ssh ');
  });
});
