/**
 * npm-cache-node — health_check hook.
 *
 * Two checks:
 *   1. systemd unit running.
 *   2. `GET /-/ping` returns 200 (cache server's own health endpoint).
 *
 * Mirrors forgejo's pattern: SSH into the LXC, run a curl against
 * localhost so we don't depend on Caddy or the public DNS being up.
 * Pure function for testability + a thin defineHook adapter at the
 * bottom that injects the real execRunner.
 */

import { defineHook, execRunner } from '@celilo/capabilities';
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

  const containerIp = systems[0]?.ipv4_address ?? '';
  if (!containerIp) {
    return {
      status: 'unhealthy',
      checks: [{ name: 'config', status: 'fail', message: 'No deployed system found' }],
    };
  }
  const cachePort = config.cache_port ?? 3000;

  // 1. systemd unit running?
  logger.info('Checking npm-cache-node.service systemd unit...');
  const systemdResult = run(
    `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} "systemctl is-active npm-cache-node.service"`,
  );
  const unitActive = systemdResult.stdout.trim() === 'active';
  checks.push({
    name: 'systemd_unit',
    status: unitActive ? 'pass' : 'fail',
    message: unitActive
      ? 'npm-cache-node.service is active'
      : `npm-cache-node.service inactive: ${systemdResult.stdout.trim() || systemdResult.stderr.trim()}`,
  });

  // 2. GET /-/ping returns 200. The `-` namespace is npm-convention for
  //    server-side endpoints (npm's own registry exposes /-/ping too).
  logger.info(`Checking cache server /-/ping on :${cachePort}...`);
  const pingResult = run(
    `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} "curl -s --connect-timeout 5 --max-time 10 -o /dev/null -w '%{http_code}' http://localhost:${cachePort}/-/ping"`,
  );
  const pingStatus = pingResult.stdout.trim();
  const pingHealthy = pingStatus === '200';
  checks.push({
    name: 'cache_ping',
    status: pingHealthy ? 'pass' : 'fail',
    message: pingHealthy
      ? 'Cache server /-/ping responding'
      : `Cache server returned HTTP ${pingStatus || 'unreachable'}`,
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
