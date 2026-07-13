/**
 * Composite troubleshooting correlation (Slice 4, design D6).
 *
 * Pure Policy/Planning + Presentation — NO I/O. The MCP tools
 * (`celilo_assess_module`, `celilo_fleet_status`) are thin adapters (Rule 10.5)
 * that gather over the RO principal and hand the parsed payloads here; this file
 * correlates them into one structured verdict and is unit-tested directly with
 * no MCP client and no SSH.
 *
 * The backbone is `celilo audit --json` (the system-wide drift report): its
 * findings are keyed by `subject` (a module ID, capability name, or `'system'`),
 * so per-module correlation is a filter + a verdict fold. `module list --json`
 * supplies the full roster — audit is silent on a clean module, so a healthy
 * module only appears via the roster, never via a finding.
 *
 * Both inputs are external data → Zod-validated at this boundary (Rule 3.7). We
 * mirror the CLI's audit types here rather than import them so the MCP package
 * stays decoupled from the celilo backend (same pattern as registry-fetch.ts).
 */

import { z } from 'zod';

/** Zod mirror of the CLI's `DriftFinding` (apps/celilo audit/types.ts). */
const DriftFindingSchema = z.object({
  category: z.string(),
  severity: z.enum(['todo', 'drift', 'blocked']),
  code: z.string(),
  message: z.string(),
  details: z.string().optional(),
  remediation: z.string().optional(),
  actionable: z.boolean().optional(),
  subject: z.string(),
});
export type DriftFinding = z.infer<typeof DriftFindingSchema>;

const AuditVerdictSchema = z.enum(['READY', 'DRIFT', 'BLOCKED']);
export type AuditVerdict = z.infer<typeof AuditVerdictSchema>;

/** Zod mirror of the CLI's `SystemAuditReport`. Extra keys tolerated. */
export const AuditReportSchema = z.object({
  version: z.number(),
  verdict: AuditVerdictSchema,
  generatedAt: z.string(),
  findings: z.array(DriftFindingSchema),
});
export type AuditReport = z.infer<typeof AuditReportSchema>;

/** One row of `module list --json` — permissive, only the fields we correlate. */
const ModuleRowSchema = z.object({
  id: z.string(),
  version: z.string(),
  state: z.string(),
  description: z.string().nullish(),
  errorMessage: z.string().nullish(),
});
export type ModuleRow = z.infer<typeof ModuleRowSchema>;

export const ModuleListSchema = z.object({ modules: z.array(ModuleRowSchema) });

/**
 * Fold a set of findings into a verdict, same precedence as the CLI's
 * `computeVerdict`: any `blocked` → BLOCKED, any `drift` → DRIFT, else READY.
 * `todo` findings are informational reminders and never escalate past READY.
 */
export function verdictOf(findings: DriftFinding[]): AuditVerdict {
  if (findings.some((f) => f.severity === 'blocked')) return 'BLOCKED';
  if (findings.some((f) => f.severity === 'drift')) return 'DRIFT';
  return 'READY';
}

/** The correlated assessment of a single module. */
export interface ModuleAssessment {
  moduleId: string;
  /** Whether the module exists in the roster. */
  installed: boolean;
  state: string | null;
  version: string | null;
  /** Deploy-time error recorded on the module row, if any. */
  error: string | null;
  /** Per-module verdict folded from this module's audit findings. */
  verdict: AuditVerdict;
  /** Every audit finding whose `subject` is this module. */
  findings: DriftFinding[];
}

/**
 * Assess one module: overlay its audit findings (subject === id) onto its roster
 * row. An unknown id yields `installed: false` with a READY verdict and no
 * findings — the caller can distinguish "healthy" from "not installed" by the flag.
 */
export function assessModule(
  report: AuditReport,
  modules: ModuleRow[],
  moduleId: string,
): ModuleAssessment {
  const row = modules.find((m) => m.id === moduleId) ?? null;
  const findings = report.findings.filter((f) => f.subject === moduleId);
  return {
    moduleId,
    installed: row !== null,
    state: row?.state ?? null,
    version: row?.version ?? null,
    error: row?.errorMessage ?? null,
    verdict: verdictOf(findings),
    findings,
  };
}

/** One module's line in the fleet roll-up. */
export interface FleetModuleStatus {
  moduleId: string;
  state: string;
  version: string;
  verdict: AuditVerdict;
  findingCount: number;
}

/** The correlated fleet-wide status. */
export interface FleetStatus {
  /** Overall audit verdict for the whole system. */
  verdict: AuditVerdict;
  generatedAt: string;
  modules: FleetModuleStatus[];
  /** Finding tallies by severity across the whole report. */
  findingsBySeverity: { blocked: number; drift: number; todo: number };
  /**
   * Findings not attributable to any roster module — subject `'system'`, a
   * capability name, or a module that isn't installed. Surfaces cross-cutting
   * and capability-resolution problems the per-module rows don't carry.
   */
  systemFindings: DriftFinding[];
}

/**
 * Roll up the whole fleet: every roster module with its per-module verdict +
 * finding count, the overall verdict, severity tallies, and the leftover
 * non-module findings.
 */
export function fleetStatus(report: AuditReport, modules: ModuleRow[]): FleetStatus {
  const moduleIds = new Set(modules.map((m) => m.id));
  const moduleStatuses: FleetModuleStatus[] = modules.map((m) => {
    const findings = report.findings.filter((f) => f.subject === m.id);
    return {
      moduleId: m.id,
      state: m.state,
      version: m.version,
      verdict: verdictOf(findings),
      findingCount: findings.length,
    };
  });

  const tally = { blocked: 0, drift: 0, todo: 0 };
  for (const f of report.findings) tally[f.severity] += 1;

  return {
    verdict: report.verdict,
    generatedAt: report.generatedAt,
    modules: moduleStatuses,
    findingsBySeverity: tally,
    systemFindings: report.findings.filter((f) => !moduleIds.has(f.subject)),
  };
}
