import { eq } from 'drizzle-orm';
import { type DbClient, getDb } from '../../db/client';
import { modules, modules as modulesTable, monitors } from '../../db/schema';
import { moduleHealthCell } from '../../services/alerting/format';
import { loadAllLiveAlerts, summariseByModule } from '../../services/alerting/store';
import { formatPausedDuration } from '../../services/module-pause';
import { hasFlag } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle module list command
 *
 * Usage: celilo module list [--json]
 *
 * @returns Command result
 */
export async function handleModuleList(
  flags: Record<string, string | boolean> = {},
): Promise<CommandResult> {
  const db = getDb();

  // Query all modules
  const moduleRows = db.select().from(modules).all();

  // Stable machine-readable roster — the backbone the MCP composite
  // troubleshooting tools correlate audit findings against (ce-77i.5).
  if (hasFlag(flags, 'json')) {
    return {
      success: true,
      message: JSON.stringify({ modules: moduleRows }, null, 2),
      rawOutput: true,
      data: moduleRows,
    };
  }

  if (moduleRows.length === 0) {
    return {
      success: true,
      message: 'No modules installed',
    };
  }

  // Observed health, derived from live alerts rather than from module state.
  // The two answer different questions: `state` says whether someone
  // deliberately verified this module, `health` says whether it is working
  // right now. "not observed" is a finding, not a blank — see design D15.
  const health = loadObservedHealth(db);

  // Format module list
  const lines = ['Installed modules:', ''];
  for (const module of moduleRows) {
    const observed = health.get(module.id);
    const healthNote = observed ? `  [${observed}]` : '';
    // A pause suppresses the alerting that would otherwise report this module
    // as down, so the state alone is not enough — the AGE is what separates a
    // maintenance window from an outage nobody remembers taking (design D7).
    const stateCell =
      module.state === 'PAUSED'
        ? `PAUSED (${formatPausedDuration(module.pausedAt)})`
        : module.state;
    lines.push(`${module.id} (v${module.version}) - ${stateCell}${healthNote}`);
    if (module.state === 'PAUSED' && module.pauseReason) {
      lines.push(`  Paused: ${module.pauseReason}`);
    }
    if (module.description) {
      lines.push(`  ${module.description}`);
    }
    if (module.errorMessage) {
      lines.push(`  Error: ${module.errorMessage}`);
    }
    lines.push('');
  }

  return {
    success: true,
    message: lines.join('\n'),
    data: moduleRows,
  };
}

/**
 * Observed health per module: `ok`, `N firing`, `suppressed`, or
 * `not observed`.
 *
 * Only computed for DEPLOYED modules — a module still being imported has
 * nothing to observe, and reporting it as unwatched would be noise rather
 * than a finding.
 */
function loadObservedHealth(db: DbClient): Map<string, string> {
  const monitored = new Set(
    db
      .select({ target: monitors.target })
      .from(monitors)
      .where(eq(monitors.enabled, true))
      .all()
      .map((m) => m.target),
  );
  const byModule = summariseByModule(loadAllLiveAlerts(db));

  const result = new Map<string, string>();
  for (const module of db.select().from(modulesTable).all()) {
    if (module.state !== 'INSTALLED' && module.state !== 'VERIFIED') continue;

    const summary = byModule.get(module.id) ?? [];
    result.set(
      module.id,
      moduleHealthCell({
        monitored: monitored.has(module.id),
        firingCount: summary.filter((s) => !s.suppressed).length,
        suppressed: summary.length > 0 && summary.every((s) => s.suppressed),
      }),
    );
  }
  return result;
}
