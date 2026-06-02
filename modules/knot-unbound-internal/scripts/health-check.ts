/**
 * Internal DNS (Knot + Unbound) health check.
 *
 * Runs two SOA queries: one against Knot on :5353 and one against Unbound
 * on :53. Both must respond. The shell-facing work is factored through an
 * injectable `Runner` for unit-testability.
 */

import { defineHook, execRunner } from '@celilo/capabilities';
import type { HookLogger, Runner } from '@celilo/capabilities';
import type { KnotUnboundInternalConfig } from '../celilo/types';

export interface KnotHealthDeps {
  run: Runner;
  config: KnotUnboundInternalConfig;
  logger: HookLogger;
}

export async function knotHealthCheck(deps: KnotHealthDeps): Promise<void> {
  const { run, config, logger } = deps;

  const serverIp = String(
    (config as unknown as Record<string, unknown>).target_ip ?? '',
  ).split('/')[0];

  if (!serverIp) {
    throw new Error('No target_ip configured');
  }

  const zone = config.domain ?? '';

  logger.info(`Checking Knot DNS at ${serverIp}:5353 for zone ${zone}`);
  const knotResult = run(`dig @${serverIp} -p 5353 ${zone}. SOA +short +time=3`, {
    timeoutMs: 5_000,
  });
  if (!knotResult.ok) {
    throw new Error(`Knot DNS at ${serverIp}:5353 is not responding`);
  }

  logger.info(`Checking Unbound at ${serverIp}:53`);
  const unboundResult = run(`dig @${serverIp} ${zone}. SOA +short +time=3`, {
    timeoutMs: 5_000,
  });
  if (!unboundResult.ok) {
    throw new Error(`Unbound at ${serverIp}:53 is not responding`);
  }

  logger.success('DNS server healthy (Knot:5353 + Unbound:53)');
}

export default defineHook<KnotUnboundInternalConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  optional: [],
  handler: async ({ config, logger }) =>
    knotHealthCheck({ run: execRunner, config, logger }),
});
