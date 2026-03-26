/**
 * Health Check Runner
 *
 * Invokes health_check hooks on plugins and parses structured results.
 * Updates plugin state to VERIFIED on successful health checks.
 */

import { eq } from 'drizzle-orm';
import { FuelGauge } from '../cli/fuel-gauge';
import type { DbClient } from '../db/client';
import { plugins } from '../db/schema';
import { loadCapabilityFunctions } from '../hooks/capability-loader';
import { invokeHook } from '../hooks/executor';
import { createConsoleLogger, createGaugeLogger } from '../hooks/logger';
import type { HookResult } from '../hooks/types';
import type { PluginManifest } from '../manifest/schema';
import { decryptSecret } from '../secrets/encryption';
import { getOrCreateMasterKey } from '../secrets/master-key';

export interface HealthCheckItem {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  message: string;
  details?: string;
}

export interface HealthCheckResult {
  pluginId: string;
  status: 'healthy' | 'degraded' | 'unhealthy' | 'no-checks' | 'error';
  checks: HealthCheckItem[];
  error?: string;
}

/**
 * Run health checks for a single plugin
 */
export async function runPluginHealthCheck(
  pluginId: string,
  db: DbClient,
  options: { debug?: boolean } = {},
): Promise<HealthCheckResult> {
  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
  if (!plugin) {
    return { pluginId, status: 'error', checks: [], error: 'Plugin not found' };
  }

  const manifest = plugin.manifestData as PluginManifest;
  const hookDef = manifest.hooks?.health_check;

  if (!hookDef) {
    return { pluginId, status: 'no-checks', checks: [] };
  }

  // Build config and secrets for hook context
  const { pluginConfigs, secrets } = await import('../db/schema');
  const configs = db.select().from(pluginConfigs).where(eq(pluginConfigs.pluginId, pluginId)).all();
  const configMap: Record<string, unknown> = {};
  for (const c of configs) {
    configMap[c.key] = c.valueJson ? JSON.parse(c.valueJson) : c.value;
  }

  const secretRecords = db.select().from(secrets).where(eq(secrets.pluginId, pluginId)).all();
  const masterKey = await getOrCreateMasterKey();
  const secretMap: Record<string, string> = {};
  for (const s of secretRecords) {
    secretMap[s.name] = decryptSecret(
      { encryptedValue: s.encryptedValue, iv: s.iv, authTag: s.authTag },
      masterKey,
    );
  }

  const capabilityFunctions = await loadCapabilityFunctions(pluginId, db);

  // Run the hook
  let hookResult: HookResult;
  if (options.debug) {
    const logger = createConsoleLogger(pluginId, 'health_check');
    hookResult = await invokeHook(
      plugin.sourcePath,
      'health_check',
      hookDef,
      {},
      configMap,
      secretMap,
      logger,
      { debug: true, capabilities: capabilityFunctions },
    );
  } else {
    const gauge = new FuelGauge(`Checking ${pluginId}`);
    gauge.start();
    const logger = createGaugeLogger(gauge, pluginId, 'health_check');
    hookResult = await invokeHook(
      plugin.sourcePath,
      'health_check',
      hookDef,
      {},
      configMap,
      secretMap,
      logger,
      { debug: false, capabilities: capabilityFunctions },
    );
    gauge.stop(hookResult.success);
  }

  if (!hookResult.success) {
    return {
      pluginId,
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

  // Update plugin state to VERIFIED if healthy or degraded
  if (status === 'healthy' || status === 'degraded') {
    db.update(plugins).set({ state: 'VERIFIED' }).where(eq(plugins.id, pluginId)).run();
  } else if (plugin.state === 'VERIFIED') {
    // Revert to INSTALLED if previously verified but now unhealthy
    db.update(plugins).set({ state: 'INSTALLED' }).where(eq(plugins.id, pluginId)).run();
  }

  return { pluginId, status, checks };
}

/**
 * Run health checks for all deployed plugins
 */
export async function runAllHealthChecks(
  db: DbClient,
  options: { debug?: boolean } = {},
): Promise<HealthCheckResult[]> {
  const allPlugins = db.select().from(plugins).all();
  const results: HealthCheckResult[] = [];

  for (const plugin of allPlugins) {
    // Only check plugins that have been deployed
    if (!['INSTALLED', 'VERIFIED'].includes(plugin.state)) {
      continue;
    }
    const result = await runPluginHealthCheck(plugin.id, db, options);
    results.push(result);
  }

  return results;
}
