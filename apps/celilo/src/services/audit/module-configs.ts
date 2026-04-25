/**
 * Module config drift check.
 *
 * For each installed module, walks `manifest.variables.owns` looking
 * for variables that should have a value set but don't. The check
 * ignores `source != 'user'` variables — those are auto-derived from
 * infrastructure / capability data and aren't supposed to be set by
 * the user.
 *
 * Severity rules (per CELILO_UPDATE D6):
 * - `required: true` AND no current value AND no `default:` → BLOCKED
 *   (the user has to set it; `system update` would otherwise fail at
 *   deploy time anyway)
 * - `required: false` (or has a `default:`) AND no current value →
 *   DRIFT (informational; default applies)
 * - has a current value → no finding
 */

import type { ModuleManifest, VariableDeclare } from '../../manifest/schema';
import type { DriftFinding } from './types';

export interface InstalledModuleConfig {
  id: string;
  manifest: ModuleManifest;
  /** Map of config key → current value (string for primitives, parsed object for complex). */
  configs: Record<string, unknown>;
}

export interface ModuleConfigsAuditDeps {
  modules: InstalledModuleConfig[];
}

function isUnset(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

function ownVariableFindings(
  moduleId: string,
  variable: VariableDeclare,
  currentValue: unknown,
): DriftFinding[] {
  // Only audit user-sourced variables. Infrastructure/capability/system/
  // terraform variables are auto-derived elsewhere; complaining about
  // them being unset is noise.
  if (variable.source !== 'user') return [];
  if (!isUnset(currentValue)) return [];

  const hasDefault = variable.default !== undefined && variable.default !== null;

  if (variable.required && !hasDefault) {
    return [
      {
        category: 'module_configs',
        severity: 'blocked',
        code: 'module_config_required_unset',
        message: `${moduleId}: required config "${variable.name}" is not set`,
        details: variable.description,
        remediation: `celilo module config set ${moduleId} ${variable.name} <value>`,
        subject: moduleId,
      },
    ];
  }

  // Optional or has a default — informational.
  return [
    {
      category: 'module_configs',
      severity: 'drift',
      code: 'module_config_unset',
      message: `${moduleId}: config "${variable.name}" is unset${hasDefault ? ` (default: ${JSON.stringify(variable.default)})` : ''}`,
      details: variable.description,
      remediation: `celilo module config set ${moduleId} ${variable.name} <value>`,
      subject: moduleId,
    },
  ];
}

export async function auditModuleConfigs(deps: ModuleConfigsAuditDeps): Promise<DriftFinding[]> {
  const findings: DriftFinding[] = [];

  for (const m of deps.modules) {
    const owned = m.manifest.variables?.owns ?? [];
    for (const variable of owned) {
      findings.push(...ownVariableFindings(m.id, variable, m.configs[variable.name]));
    }
  }

  return findings;
}
