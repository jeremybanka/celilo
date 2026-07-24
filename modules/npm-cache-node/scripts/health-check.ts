/**
 * npm-cache-node — health_check hook.
 *
 * Two checks:
 *   1. systemd unit running.
 *   2. `GET /-/ping` returns 200 (cache server's own health endpoint).
 *
 * Both run through the read-only `probe` primitive (openspec/changes/unified-management-no-ssh/proposal.md)
 * — no hand-built SSH. The HTTP probe curls localhost *on the box* so the
 * check doesn't depend on Caddy or public DNS. Pure function for testability +
 * a thin defineHook adapter at the bottom that injects the real execRunner.
 */

import { defineHook, execRunner, probe } from '@celilo/capabilities';
import type {
  DeployedSystem,
  HealthCheckItem,
  HealthCheckOutput,
  HookLogger,
  Runner,
} from '@celilo/capabilities';
import type { NpmCacheNodeConfig } from '../celilo/types';

export interface NpmCacheNodeHealthDeps {
  run: Runner;
  config: NpmCacheNodeConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
}

export async function npmCacheNodeHealthCheck(
  deps: NpmCacheNodeHealthDeps,
): Promise<HealthCheckOutput> {
  const { run, config, systems, logger } = deps;
  const checks: HealthCheckItem[] = [];

  const system = systems[0];
  if (!system) {
    return {
      status: 'unhealthy',
      checks: [{ name: 'config', status: 'fail', message: 'No deployed system found' }],
    };
  }
  const cachePort = config.cache_port ?? 3000;

  // 1. systemd unit running?
  logger.info('Checking npm-cache-node.service systemd unit...');
  const unit = probe(system, { kind: 'systemd', unit: 'npm-cache-node.service' }, run);
  checks.push({
    name: 'systemd_unit',
    status: unit.healthy ? 'pass' : 'fail',
    message: unit.healthy ? 'npm-cache-node.service is active' : unit.detail,
  });

  // 2. GET /-/ping returns 200. The `-` namespace is npm-convention for
  //    server-side endpoints (npm's own registry exposes /-/ping too).
  logger.info(`Checking cache server /-/ping on :${cachePort}...`);
  const ping = probe(system, { kind: 'http', url: `http://localhost:${cachePort}/-/ping` }, run);
  checks.push({
    name: 'cache_ping',
    status: ping.healthy ? 'pass' : 'fail',
    message: ping.healthy ? 'Cache server /-/ping responding' : ping.detail,
  });

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const status = hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy';

  logger.success(
    `Health: ${status} (${checks.filter((c) => c.status === 'pass').length}/${checks.length} pass)`,
  );
  return { status, checks };
}

export default defineHook<NpmCacheNodeConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, systems, logger }) =>
    npmCacheNodeHealthCheck({
      run: execRunner,
      config,
      systems,
      logger,
    }),
});
