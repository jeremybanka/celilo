/**
 * `ws` — the entry point.
 *
 * Phase 1 §1–§3 only: the depth primitive and the overlay / resolver /
 * resolution rungs, which are the rungs a WireGuard rollout turns red. The
 * remaining rungs (§4), the suppression pass (§5) and the real report and TUI
 * (§6) are not built yet, so this prints findings in rung order with no
 * suppression applied and says so.
 */

import { explainDepths } from './depth';
import { Deadline, run } from './exec';
import { type Finding, RUNGS } from './findings';
import { overlayRung } from './rungs/overlay';
import { resolutionRung } from './rungs/resolution';
import { resolverRung } from './rungs/resolver';
import { readSystemState } from './state';

/** Total run budget. Every probe timeout is clamped to what remains of it. */
const RUN_BUDGET_MS = 30_000;

export interface Report {
  version: 1;
  generatedAt: string;
  /** Rungs this build actually evaluates. Absent rungs are absent, not green. */
  rungsEvaluated: readonly string[];
  findings: Finding[];
}

export async function runReport(budgetMs = RUN_BUDGET_MS): Promise<Report> {
  const deadline = Deadline.in(budgetMs);
  const state = await readSystemState(run, deadline);
  const deps = { run, deadline };

  const [overlay, resolution] = await Promise.all([
    overlayRung(state, deps),
    resolutionRung(state, deps),
  ]);
  const findings = [...overlay, ...resolverRung(state), ...resolution].sort(
    (a, b) => RUNGS.indexOf(a.rung) - RUNGS.indexOf(b.rung),
  );

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    rungsEvaluated: ['overlay', 'resolver', 'resolution'],
    findings,
  };
}

const SEVERITY_MARK = { fault: '✗', warn: '!', info: '·' } as const;

function render(report: Report): string {
  const lines = [
    `wellspring — ${report.generatedAt}`,
    `rungs evaluated: ${report.rungsEvaluated.join(', ')} (link, address, gateway, transit, captive, app and fleet are not built yet — treat them as unknown, not green)`,
    '',
  ];
  for (const f of report.findings) {
    lines.push(`${SEVERITY_MARK[f.severity]} [${f.rung}] ${f.title}`);
    if (f.detail) lines.push(`    ${f.detail.replace(/\n/g, '\n    ')}`);
    // The depth disagreement IS the diagnosis, so it is evidence, not a detail.
    if (f.depths) lines.push(`    evidence: ${explainDepths(f.depths)}`);
    if (f.remediation) lines.push(`    → ${f.remediation}`);
    lines.push(`    ${f.key}`);
    lines.push('');
  }
  if (report.findings.length === 0) lines.push('No findings on the rungs that are built.');
  return lines.join('\n');
}

if (import.meta.main) {
  const report = await runReport();
  const wantsJson = process.argv.includes('--json');
  process.stdout.write(wantsJson ? `${JSON.stringify(report, null, 2)}\n` : `${render(report)}\n`);
  process.exit(report.findings.some((f) => f.severity === 'fault') ? 1 : 0);
}
