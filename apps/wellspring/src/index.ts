/**
 * `ws` — the entry point.
 *
 * Two evaluation tiers. The QUICK one runs only what is answerable from state
 * already read — no probe leaves the host, and it costs milliseconds. The full
 * one adds everything that talks to something. Both produce the same `Report`,
 * and the report names what it did NOT evaluate, because that is the only way a
 * surface can be honest about its coverage.
 */

import { ACTION_LEGEND, type Action, actionFor, actionMarker } from './actions';
import { type WellspringConfig, loadConfig } from './config';
import { explainDepths } from './depth';
import { type CommandRunner, Deadline, run as systemRun } from './exec';
import { type Finding, RUNGS } from './findings';
import { applySuppression, isActionable, rootCause } from './ladder';
import { appRung, postureRung } from './rungs/app';
import { cachePath, fleetRung, readCacheFile, writeCacheFile } from './rungs/fleet';
import { addressFindings, linkFindings } from './rungs/local';
import { egressIdentityFinding, overlayFindings } from './rungs/overlay';
import {
  captiveRung,
  gatewayConfigFindings,
  gatewayProbeFindings,
  transitRung,
} from './rungs/path';
import { resolutionRung } from './rungs/resolution';
import { resolverRung } from './rungs/resolver';
import { readSystemState } from './state';
import { defaultStorePath, isSilenced, loadStore, markFullRun, observe, saveStore } from './store';

/**
 * What the quick tier covers, and what it does not.
 *
 * The split is not arbitrary and it is not even: everything in QUICK is
 * answerable from configuration already read, at a cost of milliseconds and no
 * traffic. Everything in PROBING leaves the host. Naming both, in the report,
 * is what lets a surface say honestly what it did not look at.
 */
export const QUICK_RUNGS = [
  'link',
  'address',
  'gateway (config)',
  'overlay (config)',
  'resolver',
  'posture',
] as const;

export const PROBING_RUNGS = [
  'gateway (probes)',
  'overlay (egress)',
  'resolution',
  'transit',
  'captive',
  'app',
  'fleet',
] as const;

export interface Report {
  version: 1;
  generatedAt: string;
  /** Rungs this run actually evaluated. Absent rungs are absent, not green. */
  rungsEvaluated: readonly string[];
  /**
   * Rungs this run did NOT evaluate, and why they were skipped.
   *
   * In the report DATA rather than inferred by a surface, because the one thing
   * every surface must be able to say honestly is what it did not look at. A
   * quick run that rendered like a full one would assert five rungs it never
   * ran — at the surface glanced at most often and read fastest.
   */
  rungsSkipped: readonly string[];
  /** True when only the no-cost rungs ran. */
  quick: boolean;
  /** When the full ladder last completed, epoch ms. Null if it never has. */
  lastFullRunAt: number | null;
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
  /**
   * Run ONLY the rungs answerable from already-collected state, issuing no
   * probe that leaves the host. Sub-second, and enough for every fault this
   * tool has caught in practice — all of which were configuration
   * disagreements.
   */
  quick?: boolean;
  /** Injected for tests, which assert on the commands actually spawned. */
  run?: CommandRunner;
  /** Pass one in to be able to cut the run short — see `Deadline.expire()`. */
  deadline?: Deadline;
  onProgress?: (event: ProgressEvent) => void;
}

export async function runReport(options: ReportOptions | number = {}): Promise<Report> {
  const opts: ReportOptions = typeof options === 'number' ? { budgetMs: options } : options;
  const config = opts.config ?? loadConfig().config;
  const quick = opts.quick === true;
  const deadline = opts.deadline ?? Deadline.in(opts.budgetMs ?? config.runBudgetMs);
  /**
   * Bound to the deadline HERE, once, rather than threaded through every probe.
   *
   * The rungs call `run` about twenty times and each one already computes its
   * own `deadline.clamp(...)`, so passing the signal at each call site would be
   * twenty edits and twenty chances to forget one — and a probe that forgot
   * would be the wedged probe `esc` cannot interrupt. Wrapping at the single
   * point where `run` and `deadline` first meet makes it impossible to miss.
   */
  const baseRun = opts.run ?? systemRun;
  const run: CommandRunner = (argv, timeoutMs) => baseRun(argv, timeoutMs, deadline.signal);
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
  const state = await readSystemState(run, deadline, undefined, undefined, undefined, !quick);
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

  // The quick tier: everything answerable from state already collected, plus
  // the two rungs whose commands read local tables (`arp` reads the cache, it
  // does not send a request; `socketfilterfw`/`pfctl` are local). No probe here
  // leaves the host.
  const [gatewayConfig, posture] = await Promise.all([
    step('gateway', () => gatewayConfigFindings(state, deps)),
    step('posture', () => postureRung(deps)),
  ]);
  const quickFindings = [
    ...linkFindings(state),
    ...addressFindings(state),
    ...gatewayConfig,
    ...overlayFindings(state),
    ...resolverRung(state),
    ...posture,
  ];

  const raw = [...quickFindings];

  if (!quick) {
    const [gatewayProbes, egress, resolution, transit, captive, app] = await Promise.all([
      step('gateway', () => gatewayProbeFindings(state, deps)),
      step('overlay', () => egressIdentityFinding(state, deps)),
      step('resolution', () => resolutionRung(state, deps)),
      step('transit', () => transitRung(state, deps)),
      step('captive', () => captiveRung(deps)),
      step('app', () => appRung(deps)),
    ]);
    raw.push(
      ...gatewayProbes,
      ...(egress ? [egress] : []),
      ...resolution,
      ...transit,
      ...captive,
      ...app,
    );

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
  }

  raw.sort((a, b) => RUNGS.indexOf(a.rung) - RUNGS.indexOf(b.rung));

  // §5: fold this run into the local store (for the grace window), apply
  // suppression, and drop anything the operator has silenced.
  const now = Date.now();
  let store = observe(
    loadStore(),
    raw.map((f) => f.key),
    now,
  );
  // Only a FULL run may claim the expensive rungs were checked.
  if (!quick) store = markFullRun(store, now);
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
    quick,
    lastFullRunAt: store.lastFullRunAt ?? null,
    rungsEvaluated: quick ? QUICK_RUNGS : [...QUICK_RUNGS, ...PROBING_RUNGS],
    rungsSkipped: quick ? PROBING_RUNGS : [],
    findings,
  };
}

const SEVERITY_MARK = { fault: '✗', warn: '!', info: '·' } as const;

function render(report: Report): string {
  const suppressedCount = report.findings.filter((f) => f.suppressedBy !== null).length;
  const lines = [
    `wellspring — ${report.generatedAt}`,
    `evaluated: ${report.rungsEvaluated.join(', ')}`,
    ...(report.rungsSkipped.length > 0
      ? [`NOT evaluated: ${report.rungsSkipped.join(', ')} — unknown, not green`]
      : []),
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
    const partial = report.rungsSkipped.length > 0;
    lines.push(
      unknowns.length === 0
        ? partial
          ? `No failing rung in what was evaluated — ${report.rungsSkipped.length} rung(s) were NOT run.`
          : 'No failing rung.'
        : `No failing rung in what was evaluated — but ${unknowns.length} thing(s) could not be established:`,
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

/**
 * PURE — flags this build understands. Anything else is an ERROR, not silence.
 *
 * `ws` used to ignore unknown arguments, which meant an OLD binary handed
 * `--menubar` printed a full plain report and exited 0. In the SwiftBar plugin
 * that is the full ladder every minute AND garbage in the menu — a stale
 * install doing the wrong thing at cost, with nothing anywhere saying so.
 */
export const KNOWN_FLAGS = ['--json', '--quick', '--menubar', '--commit'] as const;
export const KNOWN_COMMANDS = ['watch', 'report', 'undo', 'remediate', 'install-helper'] as const;

/**
 * Flags that select a NON-INTERACTIVE tier, and so must never open the TUI.
 *
 * This list is why `watch` can be the default at all. The SwiftBar plugin runs
 * `ws --menubar --quick` every single minute; if the default flipped without
 * these being exempt, every tick would try to raise an Ink app against a pipe.
 */
export const REPORT_FLAGS = ['--json', '--menubar', '--quick'] as const;

/**
 * PURE — does this argv want the interactive watch?
 *
 * `watch` is the DEFAULT: it is what the operator runs many times a day, and
 * making them type it was pure friction. Nothing is lost by flipping it,
 * because the TUI already refuses to open without a terminal, so an agent or a
 * pipe gets the static report whatever it asks for.
 *
 * Consulted only after `undo`/`remediate`/`install-helper` have run and exited,
 * so the remaining choice is watch or report.
 */
export function wantsWatch(argv: readonly string[]): boolean {
  if (argv.includes('report')) return false;
  return !argv.some((arg) => (REPORT_FLAGS as readonly string[]).includes(arg));
}

/** PURE — the unrecognised flags in an argv, if any. */
export function unknownFlags(argv: readonly string[]): string[] {
  return argv.filter(
    (arg) => arg.startsWith('-') && !(KNOWN_FLAGS as readonly string[]).includes(arg),
  );
}

if (import.meta.main) {
  const unknown = unknownFlags(process.argv.slice(2));
  if (unknown.length > 0) {
    process.stderr.write(
      `ws: unknown option(s): ${unknown.join(', ')}\n` +
        `known: ${KNOWN_FLAGS.join(', ')} — commands: ${KNOWN_COMMANDS.join(', ')}\n`,
    );
    process.exit(2);
  }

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

  // §3.5 — the non-interactive entry point the menu invokes. It MUST reuse
  // performAction, so the inverse is persisted before the mutation and the
  // mutation is refused if that write fails. A menu click gets exactly the same
  // guarantees as the TUI's confirm path; only the prompt differs.
  if (process.argv.includes('remediate')) {
    const key = process.argv[process.argv.indexOf('remediate') + 1];
    if (!key) {
      process.stderr.write('remediate needs a finding key\n');
      process.exit(2);
    }
    const { performAction, undoPath } = await import('./actions');
    // The QUICK tier first. Every action it can offer — the DNS revert, both
    // tunnel actions — is derived from local configuration, so the quick run
    // knows them, and it is what the menu clicked FROM. Re-deriving them with a
    // full ladder made a menu click sit for five seconds on a healthy network
    // and for the whole budget on a broken one, before doing something that
    // takes milliseconds.
    //
    // Fall back to a full run only when the key is not there: the
    // stale-handshake action needs `wg show` through the helper, which the
    // quick tier deliberately skips.
    const config = loadConfig().config;
    const quick = await runReport({ config, quick: true });
    const action = quick.actions[key] ?? (await runReport({ config })).actions[key];
    if (!action) {
      process.stderr.write(`no remediation for ${key}\n`);
      process.exit(1);
    }
    const outcome = await performAction(
      action,
      systemRun,
      undoPath(defaultStorePath()),
      Date.now(),
    );
    process.stdout.write(
      outcome.ok
        ? `done: ${action.describe}\nundo with \`ws undo\`: ${outcome.entry.inverse.describe}\n`
        : `NOT performed: ${outcome.reason}\n`,
    );
    process.exit(outcome.ok ? 0 : 1);
  }

  if (process.argv.includes('undo')) {
    const { undoLast, undoPath } = await import('./actions');
    const result = await undoLast(systemRun, undoPath(defaultStorePath()));
    process.stdout.write(`${result.ok ? `undone: ${result.message}` : result.message}\n`);
    process.exit(result.ok ? 0 : 1);
  }

  if (wantsWatch(process.argv.slice(2))) {
    // Ink needs a TTY for raw-mode input. Piped or redirected, it throws a
    // stack trace and exits 0 — a failure that looks like success. Fall back
    // to the static report, which is the same evaluation anyway.
    if (process.stdin.isTTY) {
      const { renderWatch } = await import('./watch');
      await renderWatch();
      process.exit(0);
    }
    // Only NAME the fallback when the TUI was asked for by name. Now that a
    // bare `ws` means watch, warning on every non-TTY run would put a line of
    // stderr in front of every agent and every pipe, for the ordinary case.
    if (process.argv.includes('watch')) {
      process.stderr.write(
        'ws watch needs an interactive terminal; printing the static report instead.\n',
      );
    }
  }

  // A config the operator wrote that is not taking effect must be LOUD. On
  // stderr, so it never contaminates --json.
  const loaded = loadConfig();
  for (const problem of loaded.problems) {
    process.stderr.write(`config: ${problem}\n`);
  }

  const report = await runReport({
    config: loaded.config,
    quick: process.argv.includes('--quick'),
  });

  if (process.argv.includes('--menubar')) {
    const { renderMenubar } = await import('./menubar');
    // Resolve from the EXECUTABLE: the plugin must invoke an installed `ws`,
    // and inside a compiled binary `import.meta.dir` is a virtual path.
    process.stdout.write(renderMenubar({ report, nowMs: Date.now(), wsPath: process.execPath }));
    // Always 0: SwiftBar treats a non-zero exit as a broken plugin and shows
    // its own error instead of ours, which would hide the very fault the icon
    // exists to report.
    process.exit(0);
  }

  const wantsJson = process.argv.includes('--json');
  process.stdout.write(wantsJson ? `${JSON.stringify(report, null, 2)}\n` : `${render(report)}\n`);
  process.exit(report.findings.some((f) => f.severity === 'fault') ? 1 : 0);
}
