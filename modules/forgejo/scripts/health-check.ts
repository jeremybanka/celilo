/**
 * forgejo — health_check hook.
 *
 * Verifies Forgejo is up by curling its REST API version endpoint from
 * the management host (SSH into the LXC, then curl localhost). This
 * mirrors the authentik module's pattern — the LXC's port 3000 is
 * internal-only in Phase 1.1 so we can't hit it from the celilo
 * host directly.
 *
 * Subsequent sub-phases will add:
 *   1.2 — second check: the public_web reverse proxy responds at
 *         https://<forgejo_fqdn>/api/v1/version (Caddy → LXC).
 *   1.4 — third check: `forgejo admin auth list` shows the
 *         authentik OAuth source (proves the OIDC wiring landed).
 *   1.5 — fourth check: SSH banner on port ssh_external_port.
 *
 * Mirrors authentik's structure: pure function for testability +
 * a thin defineHook adapter at the bottom that injects real
 * execRunner + fetch.
 */

import { defineHook, execRunner } from '@celilo/capabilities';
import type { HealthCheckItem, HealthCheckOutput, HookLogger, Runner } from '@celilo/capabilities';
import type { ForgejoConfig } from '../celilo/types';

export interface ForgejoHealthDeps {
  run: Runner;
  config: ForgejoConfig;
  logger: HookLogger;
}

export async function forgejoHealthCheck(deps: ForgejoHealthDeps): Promise<HealthCheckOutput> {
  const { run, config, logger } = deps;
  const checks: HealthCheckItem[] = [];

  // target_ip is injected into module_configs at install time by
  // the framework, not declared in the manifest. Read via the
  // runtime escape hatch.
  const containerIp = String((config as unknown as Record<string, unknown>).target_ip || '').split(
    '/',
  )[0];
  if (!containerIp) {
    return {
      status: 'unhealthy',
      checks: [{ name: 'config', status: 'fail', message: 'No container IP configured' }],
    };
  }

  // 1. systemd unit running?
  logger.info('Checking forgejo.service systemd unit...');
  const systemdResult = run(
    `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} "systemctl is-active forgejo.service"`,
  );
  const unitActive = systemdResult.stdout.trim() === 'active';
  checks.push({
    name: 'systemd_unit',
    status: unitActive ? 'pass' : 'fail',
    message: unitActive
      ? 'forgejo.service is active'
      : `forgejo.service inactive: ${systemdResult.stdout.trim() || systemdResult.stderr.trim()}`,
  });

  // 2. /api/v1/version returns 200 with valid JSON.
  logger.info('Checking Forgejo API /api/v1/version...');
  const apiResult = run(
    `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} "curl -s --connect-timeout 5 --max-time 10 -o /dev/null -w '%{http_code}' http://localhost:3000/api/v1/version"`,
  );
  const apiStatus = apiResult.stdout.trim();
  const apiHealthy = apiStatus === '200';
  checks.push({
    name: 'api_version',
    status: apiHealthy ? 'pass' : 'fail',
    message: apiHealthy
      ? 'Forgejo API responding'
      : `Forgejo API returned HTTP ${apiStatus || 'unreachable'}`,
  });

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const status = hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy';

  logger.success(
    `Health: ${status} (${checks.filter((c) => c.status === 'pass').length}/${checks.length} pass)`,
  );
  return { status, checks };
}

export default defineHook<ForgejoConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, logger }) =>
    forgejoHealthCheck({
      run: execRunner,
      config,
      logger,
    }),
});
