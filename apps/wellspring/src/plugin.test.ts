/**
 * §4 — the SwiftBar plugin file.
 *
 * A shell script cannot be unit-tested the way the TypeScript can, so these
 * assert the properties that would silently cost the operator something: the
 * wrong tier on a tick, a hardcoded checkout path, or a failure mode that
 * tells them nothing.
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const PLUGIN = join(import.meta.dir, '..', 'swiftbar', 'wellspring.1m.sh');
const src = readFileSync(PLUGIN, 'utf-8');

describe('the menu bar never pays for a probe', () => {
  test('the filename carries the one-minute interval', () => {
    // SwiftBar reads the schedule from the FILENAME. Renaming it silently
    // changes how often this runs.
    expect(PLUGIN.endsWith('wellspring.1m.sh')).toBe(true);
    expect(existsSync(PLUGIN)).toBe(true);
  });

  test('refreshOnOpen is declared', () => {
    expect(src).toContain('<swiftbar.refreshOnOpen>true</swiftbar.refreshOnOpen>');
  });

  test('every run is the QUICK tier, whatever the refresh reason', () => {
    expect(src).toContain('OUTPUT="$("$WS" --menubar --quick 2>/dev/null)"');
  });

  test('the full ladder is not invoked on any path', () => {
    // The one that matters. A menu open used to run it, which cost 5s on a
    // healthy network and the whole 30s budget on a broken one — and a broken
    // network is when the icon gets clicked. Anything that reintroduces a
    // `--menubar` without `--quick` here reintroduces that wait.
    const invocations = [...src.matchAll(/"\$WS" --menubar[^)]*/g)].map((m) => m[0]);
    expect(invocations.length).toBeGreaterThan(0);
    for (const call of invocations) expect(call).toContain('--quick');
  });

  test('the plugin is executable', () => {
    expect(statSync(PLUGIN).mode & 0o111).toBeGreaterThan(0);
  });
});

describe('§4.2 — it does not assume a checkout', () => {
  test('no repository path is baked in', () => {
    expect(src).not.toContain('apps/wellspring');
    expect(src).not.toContain('dist/ws');
    expect(src).not.toContain('.herdr');
    expect(src).not.toContain('/Users/');
  });

  test('it looks for an INSTALLED ws in more than just $PATH', () => {
    // SwiftBar runs plugins with a minimal PATH, so `command -v` alone would
    // find nothing on a machine where ws is installed perfectly well.
    expect(src).toContain('command -v ws');
    expect(src).toContain('/usr/local/bin/ws');
    expect(src).toContain('/opt/homebrew/bin/ws');
  });

  test('a missing ws fails LEGIBLY in the menu, and exits 0', () => {
    // A non-zero exit gets SwiftBar's own generic error, which says nothing
    // about what to do — and would hide the fault the icon exists to report.
    expect(src).toContain('is not installed');
    expect(src).toContain('Looked on');
    expect(src).toMatch(/echo "Install it and refresh \| refresh=true"\s*\n\s*exit 0/);
  });
});

describe('it verifies it got a MENU, rather than trusting that it did', () => {
  test("the output is checked for SwiftBar's separator", () => {
    // A `ws` predating --menubar ignores the flag and prints its ordinary
    // report, exiting 0 — so an exit code proves nothing. Found live: a stale
    // /usr/local/bin/ws did exactly this, which in a plugin means the full
    // ladder every minute AND an unreadable menu, with nothing saying why.
    expect(src).toMatch(/grep -qx -- '---'/);
  });

  test('a binary that does not speak the protocol fails legibly, exit 0', () => {
    expect(src).toContain('does not support --menubar');
    expect(src).toContain('older build');
  });

  test('output is captured, not exec-ed, so it CAN be checked', () => {
    // `exec` would hand the process over and make verification impossible.
    expect(src).not.toMatch(/exec "\$WS"/);
    expect(src).toContain('OUTPUT="$("$WS" --menubar');
  });
});
