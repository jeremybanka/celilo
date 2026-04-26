/**
 * System audit aggregator.
 *
 * Calls each drift-category check in parallel and assembles a
 * `SystemAuditReport`. Each category check is dependency-injected so
 * the aggregator can be tested in isolation and the CLI command can
 * wire the real DB / registry / health-runner / terraform binary.
 *
 * No mutations are performed by `runAudit`. The single source of
 * truth for what audit can detect is this file's `AuditDeps` shape.
 */

import { type BackupsAuditDeps, auditBackups } from './backups';
import { type CapabilityAbiAuditDeps, auditCapabilityAbi } from './capability-abi';
import { type CliVersionAuditDeps, auditCliVersion } from './cli-version';
import { type HealthAuditDeps, auditHealth } from './health';
import { type ModuleConfigsAuditDeps, auditModuleConfigs } from './module-configs';
import { type ModuleVersionsAuditDeps, auditModuleVersions } from './module-versions';
import { type SchemaAuditDeps, auditSchema } from './schema';
import { type TerraformPlanAuditDeps, auditTerraformPlan } from './terraform-plan';
import { type DriftFinding, type SystemAuditReport, computeVerdict } from './types';
import {
  type UnconfiguredModulesAuditDeps,
  auditUnconfiguredModules,
} from './unconfigured-modules';
import { type UndeployedModulesAuditDeps, auditUndeployedModules } from './undeployed-modules';

export interface AuditDeps {
  cliVersion: CliVersionAuditDeps;
  schema: SchemaAuditDeps;
  capabilityAbi: CapabilityAbiAuditDeps;
  terraformPlan: TerraformPlanAuditDeps;
  moduleVersions: ModuleVersionsAuditDeps;
  moduleConfigs: ModuleConfigsAuditDeps;
  health: HealthAuditDeps;
  backups: BackupsAuditDeps;
  undeployedModules: UndeployedModulesAuditDeps;
  unconfiguredModules: UnconfiguredModulesAuditDeps;
  /** Defaults to `Date.now()`-based ISO string. */
  now?: () => Date;
}

export async function runAudit(deps: AuditDeps): Promise<SystemAuditReport> {
  // Run all categories in parallel; each returns its own array.
  const groups = await Promise.all([
    auditCliVersion(deps.cliVersion),
    auditSchema(deps.schema),
    auditCapabilityAbi(deps.capabilityAbi),
    auditTerraformPlan(deps.terraformPlan),
    auditModuleVersions(deps.moduleVersions),
    auditModuleConfigs(deps.moduleConfigs),
    auditHealth(deps.health),
    auditBackups(deps.backups),
    auditUndeployedModules(deps.undeployedModules),
    auditUnconfiguredModules(deps.unconfiguredModules),
  ]);

  const findings: DriftFinding[] = groups.flat();
  const now = (deps.now ?? (() => new Date()))();

  return {
    version: 1,
    verdict: computeVerdict(findings),
    generatedAt: now.toISOString(),
    findings,
  };
}

// Re-export types for callers.
export type { SystemAuditReport, DriftFinding, AuditVerdict, DriftCategory } from './types';
