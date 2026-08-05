/**
 * §3 — the menu bar surface.
 *
 * The load-bearing tests are the ones about what is CLICKABLE. A menu item is
 * one click with no prompt, so the line §9.3 draws — "is there a recorded way
 * back" — is the only thing standing between a convenience and a footgun.
 */

import { describe, expect, test } from 'bun:test';
import type { Action } from './actions';
import { ICON_GLYPH } from './coverage';
import { type Finding, finding, findingKey } from './findings';
import type { Report } from './index';
import { invocation, quoteParam, renderMenubar } from './menubar';

const WS = '/usr/local/bin/ws';
const NOW = 1_000_000;

const fireable: Action = {
  findingKey: 'overlay:wg-local/check:available',
  describe: 'Bring the tunnel "wg-local" up',
  verb: 'vpn-up',
  args: ['wg-local'],
  inverse: { describe: 'Bring "wg-local" back down', verb: 'vpn-down', args: ['wg-local'] },
};

const printOnly: Action = {
  findingKey: 'resolver:Belkin USB-C LAN/check:dhcp-divergence',
  describe: 'Clear the resolvers',
  verb: 'dns-set',
  args: ['Belkin USB-C LAN', 'Empty'],
  inverse: null,
};

const upFinding: Finding = finding({
  rung: 'overlay',
  key: 'overlay:wg-local/check:available',
  severity: 'info',
  title: '"wg-local" is configured but not running',
});

const divergence: Finding = finding({
  rung: 'resolver',
  key: 'resolver:Belkin USB-C LAN/check:dhcp-divergence',
  severity: 'warn',
  title: 'disagree',
});

function report(over: Partial<Report> = {}): Report {
  return {
    version: 1,
    generatedAt: '',
    rungsEvaluated: ['link'],
    rungsSkipped: [],
    quick: false,
    lastFullRunAt: NOW,
    rootCause: null,
    findings: [],
    actions: {},
    ...over,
  };
}

const render = (over: Partial<Report> = {}) =>
  renderMenubar({ report: report(over), nowMs: NOW, wsPath: WS });

describe('§3.3 — only a recorded way back is clickable', () => {
  test('a fireable remediation runs `ws remediate <key>`', () => {
    const out = render({
      findings: [upFinding],
      actions: { [upFinding.key]: fireable },
    });
    expect(out).toContain('param0="remediate"');
    expect(out).toContain('param1="overlay:wg-local/check:available"');
  });

  test('a remediation with NO inverse is not clickable', () => {
    const out = render({
      findings: [divergence],
      actions: { [divergence.key]: printOnly },
    });
    const row = out.split('\n').find((l) => l.includes('[resolver]')) ?? '';
    expect(row).not.toContain('bash=');
    // It is still offered — as a command, in a submenu, to copy.
    expect(out).toContain('-- sudo /usr/local/libexec/ws-helper dns-set');
  });

  test('a finding with no remediation at all is not clickable', () => {
    const plain = finding({
      rung: 'link',
      key: findingKey('link', 'en0', 'carrier'),
      severity: 'info',
      title: 'en0 is up',
    });
    const row =
      render({ findings: [plain] })
        .split('\n')
        .find((l) => l.includes('[link]')) ?? '';
    expect(row).not.toContain('bash=');
  });
});

describe('every param sits behind the ONE separator SwiftBar expects', () => {
  // `text | k=v k=v`. A param appended without a `|` is not a param — SwiftBar
  // renders it as part of the label, so a warning line read
  // "…passing traffic color=orange" in the menu, in the default colour.
  const paramsOf = (line: string): string => line.split(' | ')[1] ?? '';

  test('a coloured line with no action still separates its colour', () => {
    const row =
      render({ findings: [divergence] })
        .split('\n')
        .find((l) => l.includes('[resolver]')) ?? '';
    expect(row.split(' | ').length).toBe(2);
    expect(paramsOf(row)).toBe('color=orange');
    expect(row).not.toContain('disagree color=');
  });

  test('a clickable coloured line carries both, behind one separator', () => {
    const row =
      render({ findings: [divergence], actions: { [divergence.key]: fireable } })
        .split('\n')
        .find((l) => l.includes('[resolver]')) ?? '';
    expect(row.split(' | ').length).toBe(2);
    expect(paramsOf(row)).toContain('bash=');
    expect(paramsOf(row)).toContain('color=orange');
  });

  test('an info line with nothing to say has no separator at all', () => {
    const row =
      render({
        findings: [
          finding({
            rung: 'link',
            key: findingKey('link', 'en0', 'carrier'),
            severity: 'info',
            title: 'en0 is up',
          }),
        ],
      })
        .split('\n')
        .find((l) => l.includes('[link]')) ?? '';
    expect(row).not.toContain('|');
  });
});

describe('a key with spaces cannot fire the wrong action', () => {
  test('params are quoted', () => {
    // macOS service names contain spaces ("Belkin USB-C LAN"). An unquoted
    // param would be split and a partial — or different — action fired.
    expect(quoteParam('Belkin USB-C LAN')).toBe('"Belkin USB-C LAN"');
    expect(invocation(WS, ['remediate', 'a b'])).toContain('param1="a b"');
  });

  test('an embedded quote is escaped', () => {
    expect(quoteParam('a"b')).toBe('"a\\"b"');
  });

  test('no double space when there are no params', () => {
    expect(invocation(WS, [])).not.toContain('  ');
  });
});

describe('the title carries the icon state', () => {
  test('a clean full run', () => {
    expect(render().split('\n')[0]).toBe(ICON_GLYPH.clear);
  });

  test('a clean quick tick with no recent full run is PARTIAL', () => {
    const out = renderMenubar({
      report: report({ quick: true, rungsSkipped: ['transit'], lastFullRunAt: null }),
      nowMs: NOW,
      wsPath: WS,
    });
    expect(out.split('\n')[0]).toBe(ICON_GLYPH.partial);
    expect(out.split('\n')[0]).not.toBe(ICON_GLYPH.clear);
  });

  test('a root cause names its rung in the title bar', () => {
    const fault = finding({
      rung: 'gateway',
      key: findingKey('gateway', 'x', 'reachable'),
      severity: 'fault',
      title: 'gateway down',
    });
    const out = render({ findings: [fault], rootCause: fault });
    expect(out.split('\n')[0]).toBe(`${ICON_GLYPH.fault} gateway`);
    expect(out).toContain('FIX FIRST — gateway down');
  });
});

describe('coverage and suppression are stated, not hidden', () => {
  test('the coverage summary is always present', () => {
    expect(render()).toContain('every rung evaluated');
  });

  test('a suppressed finding is listed, dimmed, and names its suppressor', () => {
    const suppressed: Finding = {
      ...finding({
        rung: 'app',
        key: findingKey('app', 'x', 'tls'),
        severity: 'fault',
        title: 'tls broken',
      }),
      suppressedBy: 'link:en0/check:carrier',
    };
    const out = render({ findings: [suppressed] });
    expect(out).toContain('explained by link:en0/check:carrier');
    expect(out).toContain('color=#808080');
  });
});

describe('the standing menu items', () => {
  test('undo, a full run, and the TUI are always offered', () => {
    const out = render();
    expect(out).toContain('param0="undo"');
    expect(out).toContain('Run the full ladder');
    expect(out).toContain('param0="watch" terminal=true');
  });

  test('the legend names no keystroke, since one surface has none', () => {
    const out = render();
    expect(out).toContain('↯');
    expect(out).toContain('✎');
    expect(out).not.toContain('with `a`');
  });
});
