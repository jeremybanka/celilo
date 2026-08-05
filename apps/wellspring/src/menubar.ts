/**
 * §3 — `ws --menubar`.
 *
 * SwiftBar renders a plugin's stdout: everything before the first `---` is the
 * menu bar title, everything after is the menu. Items carry `key=value` params,
 * and `bash=`/`param0=`… make an item run something.
 *
 * This is one more surface over one evaluation. It computes no suppression, no
 * root cause and no remediation set of its own — it renders what the `Report`
 * already decided, for the same reason `surfaces.test.ts` exists: the same
 * finding reading differently depending on which surface you opened is the
 * failure mode, not the feature.
 */

import { ACTION_LEGEND, type Action, actionMarker, asCommand, isFireable } from './actions';
import { ICON_GLYPH, coverageSummary, iconState } from './coverage';
import type { Finding } from './findings';
import type { Report } from './index';

export interface MenubarInput {
  report: Report;
  nowMs: number;
  /** Absolute path to the `ws` binary the menu items invoke. */
  wsPath: string;
}

/** SwiftBar separates the title from the menu with a line of exactly `---`. */
const SEPARATOR = '---';

const COLOR = { fault: 'red', warn: 'orange', suppressed: '#808080' } as const;

/**
 * PURE — quote a param value for SwiftBar.
 *
 * Finding keys can contain spaces, because macOS network service names do
 * ("Belkin USB-C LAN"). An unquoted param would be split and the wrong action
 * fired — or, worse, a partial one.
 */
export function quoteParam(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}

/** PURE — the params that make a menu item run `ws <args…>`. */
export function invocation(wsPath: string, args: readonly string[]): string {
  const params = args.map((arg, i) => ` param${i}=${quoteParam(arg)}`).join('');
  // `terminal=false` so nothing flashes a window; `refresh=true` so the menu
  // re-evaluates immediately after, which is how the operator sees the result
  // of what they just clicked rather than having to trust it.
  return `bash=${quoteParam(wsPath)}${params} terminal=false refresh=true`;
}

/** PURE — one finding as a menu line. */
function findingLine(f: Finding, action: Action | undefined, wsPath: string): string {
  const marker = actionMarker(action);
  const label = `${marker} [${f.rung}] ${f.title}`;

  if (f.suppressedBy) {
    return `${label} — explained by ${f.suppressedBy} | color=${COLOR.suppressed}`;
  }
  const colour =
    f.severity === 'fault'
      ? `color=${COLOR.fault}`
      : f.severity === 'warn'
        ? `color=${COLOR.warn}`
        : '';

  // §3.3: only a remediation whose inverse was captured is CLICKABLE. One with
  // no recorded way back is shown as a command instead — the §9.3 line, which
  // sits at "is there a way back", not at "is there a prompt".
  //
  // The params go behind ONE `|`, built as a list. Concatenating them onto the
  // label worked for the clickable case (which brought its own `|`) and printed
  // a bare `color=orange` as visible menu TEXT for every other warn — which is
  // what a warning line actually looked like in the menu.
  const params = [
    ...(action && isFireable(action) ? [invocation(wsPath, ['remediate', f.key])] : []),
    ...(colour ? [colour] : []),
  ];
  return params.length > 0 ? `${label} | ${params.join(' ')}` : label;
}

/** PURE — the whole menu. */
export function renderMenubar({ report, nowMs, wsPath }: MenubarInput): string {
  const state = iconState({ report, lastFullRunAt: report.lastFullRunAt, nowMs });
  const summary = coverageSummary({ report, lastFullRunAt: report.lastFullRunAt, nowMs });

  const title = report.rootCause
    ? `${ICON_GLYPH[state]} ${report.rootCause.rung}`
    : ICON_GLYPH[state];

  const lines: string[] = [title, SEPARATOR, `${summary} | color=${COLOR.suppressed}`];

  if (report.rootCause) {
    lines.push(SEPARATOR, `FIX FIRST — ${report.rootCause.title} | color=${COLOR.fault}`);
    if (report.rootCause.remediation) {
      lines.push(`-- ${report.rootCause.remediation} | color=${COLOR.suppressed}`);
    }
  }

  lines.push(SEPARATOR);
  for (const f of report.findings) {
    lines.push(findingLine(f, report.actions[f.key], wsPath));
    const action = report.actions[f.key];
    // The printed form of a non-fireable remediation goes in a submenu, so it
    // is available to copy without competing with the clickable ones.
    if (action && !isFireable(action)) {
      lines.push(`-- ${asCommand(action)} | color=${COLOR.suppressed}`);
    }
  }

  lines.push(
    SEPARATOR,
    `${ACTION_LEGEND} | color=${COLOR.suppressed}`,
    `Undo last action | ${invocation(wsPath, ['undo'])}`,
    `Run the full ladder | ${invocation(wsPath, [])}`,
    `Open ws watch | bash=${quoteParam(wsPath)} param0="watch" terminal=true`,
  );
  return `${lines.join('\n')}\n`;
}
