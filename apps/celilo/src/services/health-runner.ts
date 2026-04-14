/**
 * Health Check Runner
 *
 * Invokes health_check hooks on modules and parses structured results.
 * Updates module state to VERIFIED on successful health checks.
 */

import { eq } from 'drizzle-orm';
import { FuelGauge } from '../cli/fuel-gauge';
import type { DbClient } from '../db/client';
import { moduleInfrastructure, modules } from '../db/schema';
import { loadCapabilityFunctions } from '../hooks/capability-loader';
import { invokeHook } from '../hooks/executor';
import { createConsoleLogger, createGaugeLogger } from '../hooks/logger';
import type { HookResult } from '../hooks/types';
import type { ModuleManifest } from '../manifest/schema';
import { decryptSecret } from '../secrets/encryption';
import { getOrCreateMasterKey } from '../secrets/master-key';
import { getMachine } from './machine-pool';

export interface HealthCheckItem {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  message: string;
  details?: string;
}

export interface HealthCheckResult {
  moduleId: string;
  status: 'healthy' | 'degraded' | 'unhealthy' | 'no-checks' | 'error';
  checks: HealthCheckItem[];
  error?: string;
}

/**
 * Run health checks for a single module
 */
export async function runModuleHealthCheck(
  moduleId: string,
  db: DbClient,
  options: { debug?: boolean; noInteractive?: boolean } = {},
): Promise<HealthCheckResult> {
  const module = db.select().from(modules).where(eq(modules.id, moduleId)).get();
  if (!module) {
    return { moduleId, status: 'error', checks: [], error: 'Module not found' };
  }

  const manifest = module.manifestData as ModuleManifest;
  const hookDef = manifest.hooks?.health_check;

  if (!hookDef) {
    return { moduleId, status: 'no-checks', checks: [] };
  }

  // Build config and secrets for hook context
  const { moduleConfigs, secrets } = await import('../db/schema');
  const configs = db.select().from(moduleConfigs).where(eq(moduleConfigs.moduleId, moduleId)).all();
  const configMap: Record<string, unknown> = {};
  for (const c of configs) {
    configMap[c.key] = c.valueJson ? JSON.parse(c.valueJson) : c.value;
  }

  const secretRecords = db.select().from(secrets).where(eq(secrets.moduleId, moduleId)).all();
  const masterKey = await getOrCreateMasterKey();
  const secretMap: Record<string, string> = {};
  for (const s of secretRecords) {
    secretMap[s.name] = decryptSecret(
      { encryptedValue: s.encryptedValue, iv: s.iv, authTag: s.authTag },
      masterKey,
    );
  }

  // Inject machine IP for machine-based deployments
  const infraRecord = db
    .select()
    .from(moduleInfrastructure)
    .where(eq(moduleInfrastructure.moduleId, moduleId))
    .get();
  if (infraRecord?.machineId) {
    const machine = await getMachine(infraRecord.machineId);
    if (machine) {
      configMap['ip.primary'] = machine.ipAddress;
      configMap.container_ip = machine.ipAddress;
    }
  }

  const requiredCapabilities = manifest.requires.capabilities.map((c) => c.name);

  // Run the hook. Logger is constructed BEFORE loadCapabilityFunctions
  // so the auto-logging wrapper (HOOK_API_V2 D6) can capture it for
  // every capability call.
  let hookResult: HookResult;
  if (options.debug) {
    const logger = createConsoleLogger(moduleId, 'health_check');
    const capabilityFunctions = await loadCapabilityFunctions(moduleId, db, logger);
    hookResult = await invokeHook(
      module.sourcePath,
      'health_check',
      manifest.conductor_contract,
      hookDef,
      {},
      configMap,
      secretMap,
      logger,
      { debug: true, capabilities: capabilityFunctions, requiredCapabilities },
    );
  } else {
    const gauge = new FuelGauge(`Checking ${moduleId}`, {
      skipAnimation: options.noInteractive,
    });
    gauge.start();
    const logger = createGaugeLogger(gauge, moduleId, 'health_check');
    const capabilityFunctions = await loadCapabilityFunctions(moduleId, db, logger);
    hookResult = await invokeHook(
      module.sourcePath,
      'health_check',
      manifest.conductor_contract,
      hookDef,
      {},
      configMap,
      secretMap,
      logger,
      { debug: false, capabilities: capabilityFunctions, requiredCapabilities },
    );
    gauge.stop(hookResult.success);
  }

  if (!hookResult.success) {
    return {
      moduleId,
      status: 'error',
      checks: [],
      error: hookResult.error,
    };
  }

  // Parse structured output
  const outputs = hookResult.outputs as {
    status?: string;
    checks?: HealthCheckItem[];
  };

  const checks = outputs.checks || [];
  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');

  const status: HealthCheckResult['status'] = hasFail
    ? 'unhealthy'
    : hasWarn
      ? 'degraded'
      : 'healthy';

  // Update module state to VERIFIED if healthy or degraded
  if (status === 'healthy' || status === 'degraded') {
    db.update(modules).set({ state: 'VERIFIED' }).where(eq(modules.id, moduleId)).run();
  } else if (module.state === 'VERIFIED') {
    // Revert to INSTALLED if previously verified but now unhealthy
    db.update(modules).set({ state: 'INSTALLED' }).where(eq(modules.id, moduleId)).run();
  }

  return { moduleId, status, checks };
}

/**
 * Run health checks for all deployed modules
 */
export async function runAllHealthChecks(
  db: DbClient,
  options: { debug?: boolean } = {},
): Promise<HealthCheckResult[]> {
  const allModules = db.select().from(modules).all();
  const results: HealthCheckResult[] = [];

  for (const module of allModules) {
    // Only check modules that have been deployed
    if (!['INSTALLED', 'VERIFIED'].includes(module.state)) {
      continue;
    }
    const result = await runModuleHealthCheck(module.id, db, options);
    results.push(result);
  }

  return results;
}
