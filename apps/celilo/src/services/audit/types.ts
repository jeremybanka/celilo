/**
 * Types for the system-wide drift audit (CELILO_UPDATE D6).
 *
 * `runAudit` returns a `SystemAuditReport` aggregating findings from
 * each drift category. Each finding has a category (one of
 * `DriftCategory`), a severity (`drift` or `blocked`), a stable
 * machine-readable code, and a human-readable message + suggested
 * remediation.
 *
 * The overall verdict is computed from the findings:
 * - any `blocked` finding → BLOCKED
 * - any `drift` finding (no blocked) → DRIFT
 * - no findings → READY
 */

export type DriftCategory =
  | 'cli_version'
  | 'schema'
  | 'capability_abi'
  | 'terraform_plan'
  | 'module_versions'
  | 'module_configs'
  | 'health'
  | 'backups'
  | 'undeployed_modules'
  | 'unconfigured_modules'
  | 'services_credentials'
  | 'secrets_decryptable'
  | 'services_reachable'
  | 'machines_reachable';

export type DriftSeverity = 'drift' | 'blocked';

export type AuditVerdict = 'READY' | 'DRIFT' | 'BLOCKED';

/**
 * A single drift finding produced by a category check.
 *
 * - `category`: which check produced this
 * - `severity`: whether it gates `system update` or just informs
 * - `code`: stable machine-readable identifier (e.g. `module_version_drift`),
 *   intended for `--json` consumers
 * - `message`: short, human-readable description
 * - `details`: optional multi-line elaboration (e.g. release messages
 *   between two versions, or step-by-step guidance for non-actionable
 *   findings)
 * - `remediation`: suggested next action — either a runnable
 *   `celilo …` command (when `actionable: true`) or human-facing
 *   guidance prose (when `actionable: false`)
 * - `actionable`: when `true`, `remediation` is a runnable
 *   `celilo …` command and the TUI surfaces a one-keypress
 *   "Remediate" modal. When `false`, `remediation` is descriptive
 *   guidance and the modal is suppressed (the user has to do code
 *   work, edit a config file, or run something outside celilo).
 *   Default is `false` — conservative, since a non-runnable
 *   remediation surfaced as runnable would crash on submit.
 * - `subject`: the entity the finding is about — usually a module ID,
 *   capability name, or `'system'`. Lets the UI group findings.
 */
export interface DriftFinding {
  category: DriftCategory;
  severity: DriftSeverity;
  code: string;
  message: string;
  details?: string;
  remediation?: string;
  actionable?: boolean;
  subject: string;
}

/**
 * The aggregated report. Stable JSON shape — do not break consumers.
 *
 * `version` is bumped on incompatible schema changes to this object.
 */
export interface SystemAuditReport {
  version: 1;
  verdict: AuditVerdict;
  generatedAt: string; // ISO-8601 UTC
  findings: DriftFinding[];
}

/**
 * Compute the overall verdict from a set of findings.
 */
export function computeVerdict(findings: DriftFinding[]): AuditVerdict {
  if (findings.some((f) => f.severity === 'blocked')) return 'BLOCKED';
  if (findings.length > 0) return 'DRIFT';
  return 'READY';
}
