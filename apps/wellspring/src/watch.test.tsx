/**
 * `ws watch` — the key grammar, driven through a real Ink render.
 *
 * lazygit's split is the thing under test: **space inspects, enter acts**, and
 * nothing mutates until `enter` has been pressed twice. Asserting that on the
 * rendered frames rather than on the source is the point — a keystroke that
 * silently stopped being handled looks exactly like one that was never wired.
 *
 * The evaluation is injected. `runReport` reads the machine and probes the
 * network, so a test of the keys would otherwise be a test of the operator's
 * Wi-Fi, and a `q` here would be racing a live ladder.
 */

import { describe, expect, test } from 'bun:test';
import { render } from 'ink-testing-library';
import type { Action } from './actions';
import { type Finding, finding, findingKey } from './findings';
import type { Report } from './index';
import { WatchTui } from './watch';

const ENTER = '\r';
const SPACE = ' ';
const ESC = '\u001B';

const divergence: Finding = finding({
  rung: 'resolver',
  key: findingKey('resolver', 'Wi-Fi', 'dhcp-divergence'),
  severity: 'warn',
  title: 'Wi-Fi disagrees with its DHCP lease',
  detail: 'THE EVIDENCE',
});

const plain: Finding = finding({
  rung: 'link',
  key: findingKey('link', 'en0', 'carrier'),
  severity: 'info',
  title: 'en0 is up',
});

const revert: Action = {
  findingKey: divergence.key,
  describe: 'Clear the resolvers configured on "Wi-Fi"',
  verb: 'dns-set',
  args: ['Wi-Fi', 'Empty'],
  inverse: { describe: 'Restore 192.0.2.151 on "Wi-Fi"', verb: 'dns-set', args: ['Wi-Fi', 'x'] },
};

const REPORT: Report = {
  version: 1,
  generatedAt: '',
  rungsEvaluated: ['resolver'],
  rungsSkipped: [],
  quick: false,
  lastFullRunAt: 0,
  rootCause: null,
  findings: [divergence, plain],
  actions: { [divergence.key]: revert },
};

type App = ReturnType<typeof render>;

/**
 * Ink disambiguates a bare `esc` from the escape SEQUENCE it could be the start
 * of, so a keystroke is not observable on the next microtask. 50ms, not 10 —
 * the shorter settle passed for every printable key and flaked only on `esc`,
 * which is the key the confirm gate depends on.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

async function press(app: App, key: string): Promise<string> {
  app.stdin.write(key);
  await settle();
  return app.lastFrame() ?? '';
}

/** Render with the ladder replaced by a fixed report, and wait for the frame. */
async function watch(): Promise<App> {
  const app = render(<WatchTui evaluate={async () => REPORT} />);
  await settle();
  return app;
}

describe('space INSPECTS', () => {
  test('it drills into the selected finding, and backs out again', async () => {
    const app = await watch();
    expect(app.lastFrame()).not.toContain('THE EVIDENCE');

    expect(await press(app, SPACE)).toContain('THE EVIDENCE');
    expect(await press(app, SPACE)).not.toContain('THE EVIDENCE');
    app.unmount();
  });

  test('it never arms a remediation', async () => {
    // The whole reason the keys are split: the key that shows you things must
    // not be able to change anything.
    const app = await watch();
    expect(await press(app, SPACE)).not.toContain('Run this as root?');
    app.unmount();
  });
});

describe('enter ACTS, and the second enter confirms', () => {
  test('the first enter only arms it, and names the way back', async () => {
    const app = await watch();
    const frame = await press(app, ENTER);
    expect(frame).toContain('Run this as root?');
    expect(frame).toContain('Restore 192.0.2.151');
    expect(frame).toContain('enter confirm · esc cancel');
    app.unmount();
  });

  test('esc backs out of the armed state without running anything', async () => {
    const app = await watch();
    expect(await press(app, ENTER)).toContain('Run this as root?');
    const frame = await press(app, ESC);
    expect(frame).not.toContain('Run this as root?');
    // Back on the list, and nothing claims to have happened.
    expect(frame).toContain('en0 is up');
    expect(frame).not.toContain('done —');
    app.unmount();
  });

  test('on a finding with no remediation it says so, rather than nothing', async () => {
    // A dead keystroke in a TUI reads as a freeze.
    const app = await watch();
    await press(app, 'j');
    expect(await press(app, ENTER)).toContain('nothing to remediate here');
    app.unmount();
  });
});

describe('the footer names the keys it actually has', () => {
  test('space and enter, not the old `a`', async () => {
    const app = await watch();
    const frame = app.lastFrame() ?? '';
    expect(frame).toContain('space evidence');
    expect(frame).toContain('enter remediate');
    expect(frame).not.toContain('a remediate');
    app.unmount();
  });
});
