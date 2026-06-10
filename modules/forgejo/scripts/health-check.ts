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
import type {
  DeployedSystem,
  HealthCheckItem,
  HealthCheckOutput,
  HookLogger,
  Runner,
} from '@celilo/capabilities';
import type { ForgejoConfig } from '../celilo/types';

export interface ForgejoHealthDeps {
  run: Runner;
  config: ForgejoConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
}

export async function forgejoHealthCheck(deps: ForgejoHealthDeps): Promise<HealthCheckOutput> {
  const { run, config, systems, logger } = deps;
  const checks: HealthCheckItem[] = [];

  // The forgejo container's own IPv4 (already CIDR-stripped) from the
  // deployed-systems model. v2/MODULE_SYSTEMS_ADDRESSING.md.
  const containerIp = systems[0]?.ipv4_address ?? '';
  if (!containerIp) {
    return {
      status: 'unhealthy',
      checks: [{ name: 'config', status: 'fail', message: 'No deployed system found' }],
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

  // 3. Public URL serves through caddy with a VALID cert (ISS-0081).
  // Run from the management host with no -k: this validates the full path
  // DNS → caddy → forgejo AND that caddy actually obtained a TLS cert for the
  // FQDN. A missing/invalid cert makes curl fail — which is exactly the bug
  // this check exists to catch (a deploy that wired the backend but left the
  // public hostname unserved). NOT optional: a forgejo whose public URL is
  // dead is unhealthy, full stop.
  const fqdn = config.forgejo_fqdn;
  logger.info(`Checking public URL https://${fqdn}/api/v1/version (via caddy)...`);
  const publicResult = run(
    `curl -sS --connect-timeout 5 --max-time 10 -o /dev/null -w '%{http_code}' https://${fqdn}/api/v1/version`,
  );
  const publicStatus = publicResult.stdout.trim();
  const publicHealthy = publicStatus === '200';
  checks.push({
    name: 'public_url',
    status: publicHealthy ? 'pass' : 'fail',
    message: publicHealthy
      ? `Public URL serves via caddy (https://${fqdn} → 200, valid cert)`
      : `Public URL https://${fqdn} did not return 200 via caddy (got ${publicStatus || 'connection/TLS failure'}) — caddy likely has no site block or cert for this hostname`,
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
  handler: async ({ config, systems, logger }) =>
    forgejoHealthCheck({
      run: execRunner,
      config,
      systems,
      logger,
    }),
});
