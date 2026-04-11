/**
 * Authentik Health Check
 *
 * Verifies:
 * 1. Authentik API responds
 * 2. Docker containers running (PostgreSQL, Redis, server)
 * 3. Web UI accessible
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with typed config and
 * the contract's `HealthCheckOutput` return type.
 */

import { execSync } from 'node:child_process';
import { defineHook } from '@conductor/capabilities';
import type { HealthCheckItem } from '@conductor/capabilities';
import type { AuthentikConfig } from '../conductor/types';

function run(cmd: string, timeoutMs = 10000): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execSync(cmd, {
      encoding: 'utf-8',
      timeout: timeoutMs,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    return { ok: true, stdout, stderr: '' };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (err.stdout || '').toString().trim(),
      stderr: (err.stderr || err.message || '').toString().trim(),
    };
  }
}

export default defineHook<AuthentikConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, secrets, logger }) => {
    const checks: HealthCheckItem[] = [];

    // container_ip is injected by the framework at runtime (infrastructure-
    // derived variable, not declared in variables.owns) so it's not part of
    // AuthentikConfig. Cast through Record<string, unknown> to read it.
    const containerIp = String(
      (config as unknown as Record<string, unknown>).container_ip || '',
    ).split('/')[0];
    if (!containerIp) {
      return {
        status: 'unhealthy',
        checks: [{ name: 'config', status: 'fail', message: 'No container IP configured' }],
      };
    }

    // Check 1: Authentik API responds
    logger.info('Checking Authentik API...');
    const token = secrets.authentik_bootstrap_token || '';
    try {
      const resp = await fetch(`http://${containerIp}:9000/api/v3/admin/version/`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(10000),
      });
      checks.push({
        name: 'authentik_api',
        status: resp.ok ? 'pass' : 'fail',
        message: resp.ok ? `API responding (HTTP ${resp.status})` : `API returned HTTP ${resp.status}`,
      });
    } catch (error) {
      checks.push({
        name: 'authentik_api',
        status: 'fail',
        message: `API unreachable: ${error instanceof Error ? error.message : String(error)}`,
      });
    }

    // Check 2: Docker containers running (via SSH)
    logger.info('Checking Docker containers...');
    const dockerResult = run(
      `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} "docker compose -f /opt/authentik/docker-compose.yml ps --format json 2>/dev/null || docker compose -f /opt/authentik/docker-compose.yml ps"`,
    );

    if (dockerResult.ok) {
      const output = dockerResult.stdout;
      const serverRunning = output.includes('server') && (output.includes('Up') || output.includes('running'));
      const postgresRunning = output.includes('postgresql') && (output.includes('Up') || output.includes('running'));
      const redisRunning = output.includes('redis') && (output.includes('Up') || output.includes('running'));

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

    // Check 3: Web UI accessible
    logger.info('Checking web UI...');
    const webResult = run(
      `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} "curl -s --connect-timeout 5 --max-time 10 -o /dev/null -w '%{http_code}' http://localhost:9000/"`,
    );
    const statusCode = webResult.stdout.trim();
    const webHealthy = statusCode === '200' || statusCode === '302' || statusCode === '301';
    checks.push({
      name: 'web_ui',
      status: webHealthy ? 'pass' : 'fail',
      message: webHealthy ? `Web UI responding (HTTP ${statusCode})` : `Web UI returned HTTP ${statusCode || 'unreachable'}`,
    });

    const hasFail = checks.some((c) => c.status === 'fail');
    const hasWarn = checks.some((c) => c.status === 'warn');
    const status = hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy';

    logger.success(`Health: ${status} (${checks.filter((c) => c.status === 'pass').length}/${checks.length} pass)`);
    return { status, checks };
  },
});
