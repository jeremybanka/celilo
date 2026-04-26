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
import { createCapturingLogger, createConsoleLogger, createGaugeLogger } from '../hooks/logger';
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
 *
 * `onProgress` (when supplied) replaces the FuelGauge animation. Used
 * by the audit TUI to stream progress messages into its own UI rather
 * than letting them leak to stdout before the alt-screen takes over.
 */
export async function runModuleHealthCheck(
  moduleId: string,
  db: DbClient,
  options: {
    debug?: boolean;
    noInteractive?: boolean;
    onProgress?: (msg: string) => void;
  } = {},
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
      configMap.target_ip = machine.ipAddress;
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
      manifest.celilo_contract,
      hookDef,
      {},
      configMap,
      secretMap,
      logger,
      { debug: true, capabilities: capabilityFunctions, requiredCapabilities },
    );
  } else if (options.onProgress) {
    // TUI mode: emit a progress message instead of drawing FuelGauge
    // (which writes to stdout and would corrupt the alt-screen render).
    // Use a capturing logger to absorb hook-level log lines that would
    // otherwise leak to stdout via createConsoleLogger.
    options.onProgress(`Checking ${moduleId}`);
    const { logger } = createCapturingLogger();
    const capabilityFunctions = await loadCapabilityFunctions(moduleId, db, logger);
    hookResult = await invokeHook(
      module.sourcePath,
      'health_check',
      manifest.celilo_contract,
      hookDef,
      {},
      configMap,
      secretMap,
      logger,
      { debug: false, capabilities: capabilityFunctions, requiredCapabilities },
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
      manifest.celilo_contract,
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
 * Cap on concurrent health checks. Picked small on purpose — the
 * waits are SSH-bound, but each invocation also spins up a hook
 * subprocess locally, and an unbounded fan-out can swamp a low-spec
 * machine or a slow link. Four lets us overlap most network waits
 * without thrashing.
 */
const HEALTH_CHECK_CONCURRENCY = 4;

/**
 * Run `worker` over `items`, with at most `cap` in flight at a time.
 * Results land in input order. `worker` errors are wrapped by the
 * caller — this helper does not catch them itself.
 */
async function mapConcurrent<T, R>(
  items: T[],
  cap: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function pump(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  }
  const workers = Array.from({ length: Math.min(cap, items.length) }, pump);
  await Promise.all(workers);
  return results;
}

/**
 * Run health checks for all deployed modules.
 *
 * Parallelizes per-module checks with a small concurrency cap so SSH
 * waits overlap. Per-module failures are converted into `error`
 * results so one bad module doesn't prevent siblings from being
 * audited.
 */
export async function runAllHealthChecks(
  db: DbClient,
  options: { debug?: boolean; onProgress?: (msg: string) => void } = {},
): Promise<HealthCheckResult[]> {
  const eligible = db
    .select()
    .from(modules)
    .all()
    .filter((m) => ['INSTALLED', 'VERIFIED'].includes(m.state));

  // Wrap onProgress with a "done N/M" counter so the TUI surfaces
  // overall progress instead of flickering between the latest of
  // four concurrent in-flight checks.
  const total = eligible.length;
  let done = 0;
  const wrappedOnProgress = options.onProgress
    ? (msg: string) => {
        options.onProgress?.(`${msg} (${done}/${total} done)`);
      }
    : undefined;
  const childOptions = { ...options, onProgress: wrappedOnProgress };

  return mapConcurrent(eligible, HEALTH_CHECK_CONCURRENCY, async (module) => {
    try {
      const result = await runModuleHealthCheck(module.id, db, childOptions);
      done++;
      // Emit one final "N/M done" tick after each module completes,
      // so progress moves even when no new check is starting.
      wrappedOnProgress?.(`Checked ${module.id}`);
      return result;
    } catch (err) {
      done++;
      return {
        moduleId: module.id,
        status: 'error',
        checks: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}
