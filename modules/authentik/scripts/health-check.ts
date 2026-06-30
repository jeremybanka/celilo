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

import { defineHook, execRunner, probe } from '@celilo/capabilities';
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

export async function authentikHealthCheck(deps: AuthentikHealthDeps): Promise<HealthCheckOutput> {
  const { run, fetchImpl, systems, secrets, logger } = deps;
  const checks: HealthCheckItem[] = [];

  const system = systems[0];
  if (!system) {
    return {
      status: 'unhealthy',
      checks: [{ name: 'config', status: 'fail', message: 'No deployed system found' }],
    };
  }
  const containerIp = system.ipv4_address;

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
  // Read-only capture of `docker compose ps`; probe's command kind returns the
  // raw stdout as `detail`, which we parse for the three container states.
  const dockerResult = probe(
    system,
    {
      kind: 'command',
      command:
        'docker compose -f /opt/authentik/docker-compose.yml ps --format json 2>/dev/null || docker compose -f /opt/authentik/docker-compose.yml ps',
    },
    run,
  );

  if (dockerResult.healthy) {
    const { serverRunning, postgresRunning, redisRunning } = parseDockerComposePs(
      dockerResult.detail,
    );
    checks.push({
      name: 'docker_server',
      status: serverRunning ? 'pass' : 'fail',
      message: serverRunning
        ? 'Authentik server container running'
        : 'Authentik server not running',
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
      message: `Cannot check Docker: ${dockerResult.detail}`,
    });
  }

  logger.info('Checking web UI...');
  const web = probe(
    system,
    {
      kind: 'http',
      url: 'http://localhost:9000/',
      expectStatus: [200, 301, 302],
    },
    run,
  );
  checks.push({
    name: 'web_ui',
    status: web.healthy ? 'pass' : 'fail',
    message: web.healthy ? `Web UI responding (${web.detail})` : web.detail,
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
