/**
 * Health drift check.
 *
 * Wraps the existing health-runner. Health-check failures are
 * informational (DRIFT, not BLOCKED) — the user might want to update
 * even if some module is currently unhealthy (an update could fix it).
 *
 * The health-runner result is passed in directly so this file stays
 * pure for testing. The aggregator wires `runAllHealthChecks` to it.
 */

import type { HealthCheckResult } from '../health-runner';
import type { DriftFinding } from './types';

export interface HealthAuditDeps {
  results: HealthCheckResult[];
}

export async function auditHealth(deps: HealthAuditDeps): Promise<DriftFinding[]> {
  const findings: DriftFinding[] = [];

  for (const r of deps.results) {
    if (r.status === 'healthy' || r.status === 'no-checks') continue;

    const failingChecks = r.checks
      .filter((c) => c.status === 'fail' || c.status === 'warn')
      .map((c) => `  • ${c.name}: ${c.message}`)
      .join('\n');

    findings.push({
      category: 'health',
      severity: 'drift',
      code: r.status === 'unhealthy' ? 'health_unhealthy' : `health_${r.status}`,
      message: `${r.moduleId}: ${r.status}${r.error ? ` — ${r.error}` : ''}`,
      details: failingChecks || undefined,
      remediation: `celilo module health ${r.moduleId} --debug`,
      actionable: true,
      subject: r.moduleId,
    });
  }

  return findings;
}
