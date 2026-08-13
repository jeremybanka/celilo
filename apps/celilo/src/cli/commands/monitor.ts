/**
 * `celilo monitor` — what celilo is watching, and running a check on demand.
 *
 * Thin adapter (Rule 10.5): parse, delegate, format. The scheduling decisions
 * live in services/alerting/, and this command composes the real health runner
 * and audit checks into the injectable deps `runOneMonitor` expects.
 */

import { defineEvents, openBus } from '@celilo/event-bus';
import { getEventBusPath } from '../../config/paths';
import { getDb } from '../../db/client';
import type { MonitorKind } from '../../db/schema';
import {
  isSchedulableBuiltin,
  runBuiltinCheckForMonitor,
} from '../../services/alerting/builtin-source';
import { loadModuleCoverage } from '../../services/alerting/coverage-source';
import { HEALTH_COVERAGE_CHECK } from '../../services/alerting/health-coverage';
import {
  createMonitor,
  ensureSweepSubscriber,
  findMonitorByTarget,
  listMonitors,
  setMonitorEnabled,
} from '../../services/alerting/monitors';
import { listPolicies } from '../../services/alerting/people';
import { runOneMonitor } from '../../services/alerting/run-monitor';
import { promoteReadyAlerts } from '../../services/alerting/store';
import type { DriftCategory } from '../../services/audit/types';
import { parseIntervalMinutes } from '../../services/cadence';
import { runModuleHealthCheck } from '../../services/health-runner';
import type { CommandResult } from '../types';

const NO_SCHEMAS = defineEvents({});

/** Grace window before a newly-fired alert may notify. */
const DEFAULT_GRACE_MS = 60_000;

function buildDeps() {
  const db = getDb();
  return {
    runModuleCheck: (moduleId: string) =>
      runModuleHealthCheck(moduleId, db, { unattended: true, noInteractive: true }),
    runBuiltinCheck: (category: DriftCategory) => runBuiltinCheckForMonitor(category, db),
    loadModuleCoverage: () => loadModuleCoverage(db),
    now: () => new Date(),
    graceMs: DEFAULT_GRACE_MS,
  };
}

function handleList(): CommandResult {
  const rows = listMonitors(getDb());
  if (rows.length === 0) {
    console.log('\nNo monitors configured.\n');
    console.log('A module declaring hooks.health_check.interval gets one on deploy,');
    console.log('or add one directly:  celilo monitor add <module> --interval 15m\n');
    return { success: true, message: 'No monitors configured' };
  }

  // The POLICY column is the answer to "why did nothing page me". A monitor
  // with no policy is one whose alerts reach nobody, and until this column
  // existed there was no way to see that from the CLI at all — `assign`
  // reported success and nothing anywhere reflected the result (#481).
  const policies = new Map(listPolicies(getDb()).map((p) => [p.id, p.name]));
  const policyOf = (id: string | null) =>
    id ? (policies.get(id) ?? '(deleted policy)') : '— pages nobody';

  const width = Math.max(6, ...rows.map((r) => r.target.length));
  const policyWidth = Math.max(6, ...rows.map((r) => policyOf(r.escalationPolicyId).length));
  console.log('');
  console.log(
    `${'TARGET'.padEnd(width)}  ${'KIND'.padEnd(14)}  ${'EVERY'.padEnd(6)}  ${'POLICY'.padEnd(policyWidth)}  STATE`,
  );
  for (const monitor of rows) {
    const state = monitor.enabled ? 'enabled' : 'disabled';
    const suffix = monitor.lastRunAt ? '' : '  (never run)';
    const every = `${monitor.intervalMinutes}m`;
    console.log(
      `${monitor.target.padEnd(width)}  ${monitor.kind.padEnd(14)}  ${every.padEnd(6)}  ${policyOf(monitor.escalationPolicyId).padEnd(policyWidth)}  ${state}${suffix}`,
    );
  }
  console.log('');
  return { success: true, message: `${rows.length} monitor(s)` };
}

function handleAdd(args: string[], flags: Record<string, boolean | string>): CommandResult {
  const target = args[0];
  if (!target) {
    return { success: false, error: 'Usage: celilo monitor add <target> [--interval 15m]' };
  }

  const db = getDb();
  if (findMonitorByTarget(db, target)) {
    return { success: false, error: `A monitor for "${target}" already exists.` };
  }

  const interval = typeof flags.interval === 'string' ? flags.interval : '15m';
  const intervalMinutes = parseIntervalMinutes(interval);
  if (intervalMinutes === null) {
    return {
      success: false,
      error: `Invalid --interval "${interval}". Use a duration like "15m", "1h", or "1d".`,
    };
  }

  // A target naming an audit category is a built-in check; anything else is a
  // module's health_check hook. `isSchedulableBuiltin` is checked explicitly
  // because not every category is snake_case — `backups` is one word, and the
  // underscore heuristic alone would file it as a module hook against a module
  // that does not exist.
  const kind: MonitorKind =
    target === HEALTH_COVERAGE_CHECK || isSchedulableBuiltin(target) || target.includes('_')
      ? 'builtin_check'
      : 'module_hook';

  createMonitor(db, { kind, target, intervalMinutes });

  // Creating the first monitor is also what switches the sweep on. Registering
  // here rather than at install means a celilo with no monitors carries no
  // subscriber and does no periodic work.
  const bus = openBus({ dbPath: getEventBusPath(), events: NO_SCHEMAS });
  try {
    ensureSweepSubscriber(bus);
  } finally {
    bus.close();
  }

  return {
    success: true,
    message: `Monitoring ${target} every ${interval} (sweep runs on timer.tick.5m)`,
  };
}

async function handleRun(args: string[]): Promise<CommandResult> {
  const target = args[0];
  if (!target) return { success: false, error: 'Usage: celilo monitor run <target>' };

  const db = getDb();
  const monitor = findMonitorByTarget(db, target);
  if (!monitor) {
    return {
      success: false,
      error: `No monitor for "${target}".\n\nRun "celilo monitor list" to see configured monitors.`,
    };
  }

  const summary = await runOneMonitor(db, monitor, buildDeps());
  promoteReadyAlerts(db, new Date());

  if (summary.outcome === 'error') {
    return {
      success: true,
      message: `${target}: check could not run — ${summary.errorMessage ?? 'unknown error'}`,
    };
  }
  return {
    success: true,
    message: `${target}: ${summary.failingKeyCount} failing, ${summary.resolvedIds.length} resolved`,
  };
}

function handleToggle(args: string[], enabled: boolean): CommandResult {
  const target = args[0];
  const verb = enabled ? 'enable' : 'disable';
  if (!target) return { success: false, error: `Usage: celilo monitor ${verb} <target>` };

  const db = getDb();
  const monitor = findMonitorByTarget(db, target);
  if (!monitor) return { success: false, error: `No monitor for "${target}".` };

  setMonitorEnabled(db, monitor.id, enabled, new Date());
  return { success: true, message: `Monitor for ${target} ${enabled ? 'enabled' : 'disabled'}` };
}

export async function handleMonitor(
  subcommand: string | undefined,
  args: string[],
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  switch (subcommand) {
    case undefined:
    case 'list':
      return handleList();
    case 'add':
      return handleAdd(args, flags);
    case 'run':
      return handleRun(args);
    case 'enable':
      return handleToggle(args, true);
    case 'disable':
      return handleToggle(args, false);
    default:
      return {
        success: false,
        error: `Unknown monitor subcommand: ${subcommand}\n\nUse: list, add, run, enable, disable`,
      };
  }
}
