/**
 * Module config drift check.
 *
 * For each installed module, walks `manifest.variables.owns` looking
 * for variables that *must* have a value but don't. The check
 * ignores `source != 'user'` variables — those are auto-derived from
 * infrastructure / capability data and aren't supposed to be set by
 * the user.
 *
 * Severity rules:
 * - `required: true` AND no current value AND no `default:` → BLOCKED
 *   (the user has to set it; `system update` would otherwise fail at
 *   deploy time anyway).
 * - All other unset cases → no finding. An optional variable with a
 *   default is by definition fine when unset (the default applies);
 *   a required variable with a default is also fine (the default
 *   resolves the value). Either case as drift would just be noise.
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
        actionable: true,
        subject: moduleId,
      },
    ];
  }

  return [];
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
