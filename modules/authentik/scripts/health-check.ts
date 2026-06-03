/**
 * Authentik Health Check
 *
 * Verifies:
 * 1. Authentik API responds
 * 2. Docker containers running (PostgreSQL, Redis, server)
 * 3. Web UI accessible
 *
 * Production uses the real execSync + fetch. Tests pass mocks of both.
 */

import { defineHook, execRunner } from '@celilo/capabilities';
import type {
  DeployedSystem,
  Fetcher,
  HealthCheckItem,
  HealthCheckOutput,
  HookLogger,
  Runner,
} from '@celilo/capabilities';
import type { AuthentikConfig } from '../celilo/types';

export interface AuthentikHealthDeps {
  run: Runner;
  fetchImpl: Fetcher;
  config: AuthentikConfig;
  secrets: Record<string, string>;
  systems: DeployedSystem[];
  logger: HookLogger;
}

export function parseDockerComposePs(output: string): {
  serverRunning: boolean;
  postgresRunning: boolean;
  redisRunning: boolean;
} {
  const running = (name: string) =>
    output.includes(name) && (output.includes('Up') || output.includes('running'));
  return {
    serverRunning: running('server'),
    postgresRunning: running('postgresql'),
    redisRunning: running('redis'),
  };
}

export async function authentikHealthCheck(
  deps: AuthentikHealthDeps,
): Promise<HealthCheckOutput> {
  const { run, fetchImpl, systems, secrets, logger } = deps;
  const checks: HealthCheckItem[] = [];

  const containerIp = systems[0]?.ipv4_address ?? '';
  if (!containerIp) {
    return {
      status: 'unhealthy',
      checks: [{ name: 'config', status: 'fail', message: 'No deployed system found' }],
    };
  }

  logger.info('Checking Authentik API...');
  const token = secrets.authentik_bootstrap_token || '';
  try {
    const resp = await fetchImpl(`http://${containerIp}:9000/api/v3/admin/version/`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(10_000),
    });
    checks.push({
      name: 'authentik_api',
      status: resp.ok ? 'pass' : 'fail',
      message: resp.ok
        ? `API responding (HTTP ${resp.status})`
        : `API returned HTTP ${resp.status}`,
    });
  } catch (error) {
    checks.push({
      name: 'authentik_api',
      status: 'fail',
      message: `API unreachable: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  logger.info('Checking Docker containers...');
  const dockerResult = run(
    `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} "docker compose -f /opt/authentik/docker-compose.yml ps --format json 2>/dev/null || docker compose -f /opt/authentik/docker-compose.yml ps"`,
  );

  if (dockerResult.ok) {
    const { serverRunning, postgresRunning, redisRunning } = parseDockerComposePs(
      dockerResult.stdout,
    );
    checks.push({
      name: 'docker_server',
      status: serverRunning ? 'pass' : 'fail',
      message: serverRunning ? 'Authentik server container running' : 'Authentik server not running',
    });
    checks.push({
      name: 'docker_postgresql',
      status: postgresRunning ? 'pass' : 'fail',
      message: postgresRunning ? 'PostgreSQL container running' : 'PostgreSQL not running',
    });
    checks.push({
      name: 'docker_redis',
      status: redisRunning ? 'pass' : 'fail',
      message: redisRunning ? 'Redis container running' : 'Redis not running',
    });
  } else {
    checks.push({
      name: 'docker_containers',
      status: 'fail',
      message: `Cannot check Docker: ${dockerResult.stderr}`,
    });
  }

  logger.info('Checking web UI...');
  const webResult = run(
    `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} "curl -s --connect-timeout 5 --max-time 10 -o /dev/null -w '%{http_code}' http://localhost:9000/"`,
  );
  const statusCode = webResult.stdout.trim();
  const webHealthy = statusCode === '200' || statusCode === '302' || statusCode === '301';
  checks.push({
    name: 'web_ui',
    status: webHealthy ? 'pass' : 'fail',
    message: webHealthy
      ? `Web UI responding (HTTP ${statusCode})`
      : `Web UI returned HTTP ${statusCode || 'unreachable'}`,
  });

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const status = hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy';

  logger.success(
    `Health: ${status} (${checks.filter((c) => c.status === 'pass').length}/${checks.length} pass)`,
  );
  return { status, checks };
}

export default defineHook<AuthentikConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, secrets, systems, logger }) =>
    authentikHealthCheck({
      run: execRunner,
      fetchImpl: fetch,
      config,
      secrets,
      systems,
      logger,
    }),
});
