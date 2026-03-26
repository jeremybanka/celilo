/**
 * Plugin health check command
 *
 * Usage:
 *   conductor plugin health [plugin-id] [--json] [--debug]
 */

import { getDb } from '../../db/client';
import type { HealthCheckResult } from '../../services/health-runner';
import { runAllHealthChecks, runPluginHealthCheck } from '../../services/health-runner';
import { getArg, hasFlag } from '../parser';
import type { CommandResult } from '../types';

const STATUS_ICONS: Record<string, string> = {
  healthy: '●',
  degraded: '⚠',
  unhealthy: '✗',
  'no-checks': '—',
  error: '✗',
};

const CHECK_ICONS: Record<string, string> = {
  pass: '✓',
  warn: '⚠',
  fail: '✗',
};

function formatResult(result: HealthCheckResult): string {
  const icon = STATUS_ICONS[result.status] || '?';
  const lines: string[] = [];

  if (result.status === 'no-checks') {
    lines.push(`  ${result.pluginId} ${icon} no health check defined`);
    return lines.join('\n');
  }

  if (result.status === 'error') {
    lines.push(`  ${result.pluginId} ${icon} error: ${result.error}`);
    return lines.join('\n');
  }

  const stateNote =
    result.status === 'healthy' || result.status === 'degraded' ? ' → VERIFIED' : '';
  lines.push(`  ${result.pluginId} ${icon} ${result.status}${stateNote}`);

  for (const check of result.checks) {
    const checkIcon = CHECK_ICONS[check.status] || '?';
    lines.push(`    ${checkIcon} ${check.name.padEnd(20)} ${check.message}`);
    if (check.details) {
      lines.push(`      ${check.details}`);
    }
  }

  return lines.join('\n');
}

/**
 * Handle plugin health command
 */
export async function handlePluginHealth(
  args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const db = getDb();
  const debug = hasFlag(flags, 'debug');
  const jsonOutput = hasFlag(flags, 'json');
  const pluginId = getArg(args, 0);

  let results: HealthCheckResult[];

  if (pluginId) {
    const result = await runPluginHealthCheck(pluginId, db, { debug });
    results = [result];
  } else {
    results = await runAllHealthChecks(db, { debug });
  }

  if (jsonOutput) {
    return {
      success: true,
      message: JSON.stringify({ plugins: results }, null, 2),
    };
  }

  if (results.length === 0) {
    return {
      success: true,
      message: 'No deployed plugins to check',
    };
  }

  const output = results.map(formatResult).join('\n\n');
  const allHealthy = results.every(
    (r) => r.status === 'healthy' || r.status === 'degraded' || r.status === 'no-checks',
  );

  if (!allHealthy) {
    return {
      success: false,
      error: output,
    };
  }

  return {
    success: true,
    message: output,
  };
}
