/**
 * `ws` — the entry point.
 *
 * Phase 1 §1–§3 only: the depth primitive and the overlay / resolver /
 * resolution rungs, which are the rungs a WireGuard rollout turns red. The
 * remaining rungs (§4), the suppression pass (§5) and the real report and TUI
 * (§6) are not built yet, so this prints findings in rung order with no
 * suppression applied and says so.
 */

import { ACTION_LEGEND, type Action, actionFor, actionMarker } from './actions';
import { type WellspringConfig, loadConfig } from './config';
import { explainDepths } from './depth';
import { Deadline, run } from './exec';
import { type Finding, RUNGS } from './findings';
import { applySuppression, isActionable, rootCause } from './ladder';
import { appRung, postureRung } from './rungs/app';
import { cachePath, fleetRung, readCacheFile, writeCacheFile } from './rungs/fleet';
import { addressFindings, linkFindings } from './rungs/local';
import { overlayRung } from './rungs/overlay';
import { captiveRung, gatewayRung, transitRung } from './rungs/path';
import { resolutionRung } from './rungs/resolution';
import { resolverRung } from './rungs/resolver';
import { readSystemState } from './state';
import { defaultStorePath, isSilenced, loadStore, observe, saveStore } from './store';

/** Total run budget. Every probe timeout is clamped to what remains of it. */
const RUN_BUDGET_MS = 30_000;

export interface Report {
  version: 1;
  generatedAt: string;
  /** Rungs this build actually evaluates. Absent rungs are absent, not green. */
  rungsEvaluated: readonly string[];
  /** The lowest failing rung — the one thing to fix. Null when nothing fails. */
  rootCause: Finding | null;
  findings: Finding[];
  /**
   * Remediations, by finding key. Computed here because they need the system
   * state, and exposed on the report so every surface offers the SAME ones —
   * a TUI deriving its own would be free to offer a mutation `--json` never
   * mentioned.
   */
  actions: Record<string, Action>;
}

/** Progress events, so a caller can say what is being probed right now. */
export type ProgressEvent = { rung: string; phase: 'start' | 'done' };

export interface ReportOptions {
  budgetMs?: number;
  config?: WellspringConfig;
  /** Pass one in to be able to cut the run short — see `Deadline.expire()`. */
  deadline?: Deadline;
  onProgress?: (event: ProgressEvent) => void;
}

export async function runReport(options: ReportOptions | number = {}): Promise<Report> {
  const opts: ReportOptions = typeof options === 'number' ? { budgetMs: options } : options;
  const config = opts.config ?? loadConfig().config;
  const deadline = opts.deadline ?? Deadline.in(opts.budgetMs ?? config.runBudgetMs);
  const notify = opts.onProgress ?? (() => {});

  /** Announce a rung, run it, announce it finished. */
  const step = async <T>(rung: string, work: () => Promise<T>): Promise<T> => {
    notify({ rung, phase: 'start' });
    try {
      return await work();
    } finally {
      notify({ rung, phase: 'done' });
    }
  };

  notify({ rung: 'reading system state', phase: 'start' });
  const state = await readSystemState(run, deadline);
  notify({ rung: 'reading system state', phase: 'done' });
  const deps = {
    run,
    deadline,
    endpoint: config.celiloEndpoint,
    probeName: config.probeName,
    transitTargets: config.transitTargets,
    captiveUrl: config.captiveUrl,
    captiveExpect: config.captiveExpect,
    egressUrl: config.egressUrl,
    destinations: config.tlsDestinations,
    staleHandshakeSec: config.staleHandshakeSec,
  };

  const [overlay, resolution, gateway, transit, captive, app, posture] = await Promise.all([
    step('overlay', () => overlayRung(state, deps)),
    step('resolution', () => resolutionRung(state, deps)),
    step('gateway', () => gatewayRung(state, deps)),
    step('transit', () => transitRung(state, deps)),
    step('captive', () => captiveRung(deps)),
    step('app', () => appRung(deps)),
    step('posture', () => postureRung(deps)),
  ]);
  const raw = [
    ...linkFindings(state),
    ...addressFindings(state),
    ...gateway,
    ...overlay,
    ...resolverRung(state),
    ...resolution,
    ...transit,
    ...captive,
    ...app,
    ...posture,
  ].sort((a, b) => RUNGS.indexOf(a.rung) - RUNGS.indexOf(b.rung));

  // The fleet rung interprets every rung below it, so it runs last and is
  // given their findings.
  const cache = cachePath(defaultStorePath());
  raw.push(
    ...(await step('fleet', () =>
      fleetRung(raw, {
        ...deps,
        readCache: () => readCacheFile(cache),
        writeCache: (c) => writeCacheFile(cache, c),
      }),
    )),
  );

  // §5: fold this run into the local store (for the grace window), apply
  // suppression, and drop anything the operator has silenced.
  const now = Date.now();
  const store = observe(
    loadStore(),
    raw.map((f) => f.key),
    now,
  );
  saveStore(store);

  const suppressed = applySuppression(raw).filter((f) => !isSilenced(store, f.key, now));
  const findings = suppressed.map((f) => ({
    ...f,
    actionable: isActionable(f, store.findings[f.key]?.firstSeen, now, config.graceWindowMs),
  }));

  const actions: Record<string, Action> = {};
  for (const f of findings) {
    const action = actionFor(f, state);
    if (action) actions[f.key] = action;
  }

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    actions,
    rootCause: rootCause(findings),
    rungsEvaluated: [
      'link',
      'address',
      'gateway',
      'overlay',
      'resolver',
      'resolution',
      'transit',
      'captive',
      'app',
      'posture',
      'fleet',
    ],
    findings,
  };
}

const SEVERITY_MARK = { fault: '✗', warn: '!', info: '·' } as const;

function render(report: Report): string {
  const suppressedCount = report.findings.filter((f) => f.suppressedBy !== null).length;
  const lines = [
    `wellspring — ${report.generatedAt}`,
    `rungs evaluated: ${report.rungsEvaluated.join(', ')} every rung is built`,
    '',
  ];

  // Lead with the one thing to fix. Everything else is context for it.
  if (report.rootCause) {
    lines.push(`FIX THIS FIRST — [${report.rootCause.rung}] ${report.rootCause.title}`);
    if (report.rootCause.detail) lines.push(`    ${report.rootCause.detail}`);
    if (report.rootCause.remediation) lines.push(`    → ${report.rootCause.remediation}`);
    if (suppressedCount > 0) {
      lines.push(
        `    It explains ${suppressedCount} finding(s) above it, listed below and marked.`,
      );
    }
    lines.push('');
  } else {
    // "No failing rung" alone overstates it when something is unknown: an
    // unknown is not a pass, and the report must not read as an all-clear
    // about a picture it only half has.
    const unknowns = report.findings.filter((f) => f.severity === 'warn');
    lines.push(
      unknowns.length === 0
        ? 'No failing rung.'
        : `No failing rung — but ${unknowns.length} thing(s) could not be established:`,
      ...unknowns.map((f) => `    ? [${f.rung}] ${f.title}`),
      '',
    );
  }

  for (const f of report.findings) {
    const mark = f.suppressedBy ? '·' : SEVERITY_MARK[f.severity];
    lines.push(`${actionMarker(report.actions[f.key])} ${mark} [${f.rung}] ${f.title}`);
    if (f.suppressedBy) {
      lines.push(`    SUPPRESSED — explained by ${f.suppressedBy}. Fix that first.`);
    }
    if (f.detail) lines.push(`    ${f.detail.replace(/\n/g, '\n    ')}`);
    // The depth disagreement IS the diagnosis, so it is evidence, not a detail.
    if (f.depths) lines.push(`    evidence: ${explainDepths(f.depths)}`);
    if (f.remediation) lines.push(`    → ${f.remediation}`);
    lines.push(`    ${f.key}`);
    lines.push('');
  }
  if (report.findings.length === 0) lines.push('No findings on the rungs that are built.');
  if (Object.keys(report.actions).length > 0) lines.push(ACTION_LEGEND);
  return lines.join('\n');
}

if (import.meta.main) {
  // `ws watch` loads Ink lazily: the static report and --json must not pay for
  // a React runtime, and must still work if the TUI cannot start.
  // `ws install-helper` PRINTS THE PLAN AND STOPS unless --commit is given.
  // This installs a permanent passwordless-root path; the operator reads
  // exactly what that means and agrees to it explicitly, or nothing happens.
  if (process.argv.includes('install-helper')) {
    const { planInstall, renderPlan, runInstall } = await import('./helper/install');
    const username = process.env.SUDO_USER ?? process.env.USER ?? '';
    // Resolve from the EXECUTABLE, not import.meta.dir: inside a compiled Bun
    // binary the latter is the virtual `/$bunfs/root`, which is not a path
    // `install(1)` can read. ws-helper ships beside ws.
    const { dirname, join } = await import('node:path');
    const plan = planInstall(username, join(dirname(process.execPath), 'ws-helper'));
    process.stdout.write(`${renderPlan(plan)}\n\n`);

    if (!plan.ok || !process.argv.includes('--commit')) {
      process.stdout.write(
        plan.ok
          ? 'Nothing has been changed. Re-run as root with --commit to apply:\n  sudo ws install-helper --commit\n'
          : 'Nothing has been changed.\n',
      );
      process.exit(plan.ok ? 0 : 1);
    }

    if (process.getuid?.() !== 0) {
      process.stderr.write(
        'install-helper --commit must run as root. Nothing has been changed.\n  sudo ws install-helper --commit\n',
      );
      process.exit(1);
    }

    const outcome = await runInstall(plan);
    for (const done of outcome.performed) {
      process.stdout.write(`  ${done.code === 0 ? 'ok  ' : 'FAIL'} ${done.step.describe}\n`);
    }
    if (!outcome.ok) {
      process.stderr.write(`\ninstall-helper aborted: ${outcome.reason}\n`);
      process.exit(1);
    }
    process.stdout.write(
      '\nHelper installed. `ws` re-verifies its ownership and mode on every use.\n',
    );
    process.exit(0);
  }

  if (process.argv.includes('undo')) {
    const { undoLast, undoPath } = await import('./actions');
    const result = await undoLast(run, undoPath(defaultStorePath()));
    process.stdout.write(`${result.ok ? `undone: ${result.message}` : result.message}\n`);
    process.exit(result.ok ? 0 : 1);
  }

  if (process.argv.includes('watch')) {
    // Ink needs a TTY for raw-mode input. Piped or redirected, it throws a
    // stack trace and exits 0 — a failure that looks like success. Fall back
    // to the static report, which is the same evaluation anyway.
    if (!process.stdin.isTTY) {
      process.stderr.write(
        'ws watch needs an interactive terminal; printing the static report instead.\n',
      );
    } else {
      const { renderWatch } = await import('./watch');
      await renderWatch();
      process.exit(0);
    }
  }

  // A config the operator wrote that is not taking effect must be LOUD. On
  // stderr, so it never contaminates --json.
  const loaded = loadConfig();
  for (const problem of loaded.problems) {
    process.stderr.write(`config: ${problem}\n`);
  }

  const report = await runReport({ config: loaded.config });
  const wantsJson = process.argv.includes('--json');
  process.stdout.write(wantsJson ? `${JSON.stringify(report, null, 2)}\n` : `${render(report)}\n`);
  process.exit(report.findings.some((f) => f.severity === 'fault') ? 1 : 0);
}
