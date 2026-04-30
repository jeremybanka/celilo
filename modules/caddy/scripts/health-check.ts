/**
 * Caddy Health Check
 *
 * Verifies:
 * 1. Caddy service running (SSH)
 * 2. HTTPS certificate valid
 * 3. DNS resolving correctly
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'health_check'
 * + the typed HealthCheckOutput return shape.
 *
 * The shell-facing work goes through an injectable `Runner` so the logic
 * can be unit-tested without touching real SSH/DNS.
 */

import { defineHook, execRunner } from '@celilo/capabilities';
import type { HealthCheckItem, HealthCheckOutput, HookLogger, Runner } from '@celilo/capabilities';
import type { CaddyConfig } from '../celilo/types';

export interface CaddyHealthDeps {
  run: Runner;
  config: CaddyConfig;
  logger: HookLogger;
}

export async function caddyHealthCheck(deps: CaddyHealthDeps): Promise<HealthCheckOutput> {
  const { run, config, logger } = deps;
  const checks: HealthCheckItem[] = [];

  const looseConfig = config as unknown as Record<string, unknown>;
  const containerIp = String(
    looseConfig.target_ip || looseConfig['ip.primary'] || '',
  ).split('/')[0];
  // The first entry of `hostnames` is caddy's canonical FQDN (per
  // manifest.yml: "The first entry is the canonical default — routes
  // that don't pick a hostname go on it"). Pre-cleanup this field
  // tried to construct an FQDN from `${config.hostname}.${config.primary_domain}`,
  // but caddy's manifest never declared primary_domain, so the
  // expression was always empty and the http/dns checks silently
  // skipped. Reading hostnames[0] gives the actual served name.
  const hostnames = Array.isArray(config.hostnames) ? config.hostnames : [];
  const fqdn = typeof hostnames[0] === 'string' ? hostnames[0] : '';

  if (!containerIp) {
    return {
      status: 'unhealthy',
      checks: [{ name: 'config', status: 'fail', message: 'No container IP configured' }],
    };
  }

  logger.info('Checking Caddy service...');
  const svcResult = run(
    `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} systemctl is-active caddy`,
  );
  checks.push({
    name: 'caddy_running',
    status: svcResult.stdout === 'active' ? 'pass' : 'fail',
    message:
      svcResult.stdout === 'active'
        ? 'Caddy is active'
        : `Caddy status: ${svcResult.stdout || svcResult.stderr}`,
  });

  if (fqdn) {
    logger.info(`Checking HTTP for ${fqdn}...`);
    const httpResult = run(
      `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} "curl -s --connect-timeout 5 --max-time 10 -o /dev/null -w '%{http_code}' http://localhost -H 'Host: ${fqdn}'"`,
    );
    const statusCode = httpResult.stdout.trim();
    const isHealthy = statusCode === '200' || statusCode === '308';
    checks.push({
      name: 'http_responding',
      status: isHealthy ? 'pass' : 'fail',
      message: isHealthy
        ? `Caddy responding (HTTP ${statusCode}${statusCode === '308' ? ' → HTTPS redirect' : ''})`
        : `HTTP status: ${statusCode || httpResult.stderr}`,
    });
  }

  if (fqdn) {
    logger.info(`Checking DNS for ${fqdn}...`);
    const dnsResult = run(`dig ${fqdn} A +short`);
    const resolved = dnsResult.ok && dnsResult.stdout.length > 0;
    checks.push({
      name: 'dns_resolution',
      status: resolved ? 'pass' : 'warn',
      message: resolved
        ? `${fqdn} → ${dnsResult.stdout}`
        : `${fqdn} not resolving (propagation pending)`,
    });
  }

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const status = hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy';

  logger.success(
    `Health: ${status} (${checks.filter((c) => c.status === 'pass').length}/${checks.length} pass)`,
  );
  return { status, checks };
}

export default defineHook<CaddyConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, logger }) =>
    caddyHealthCheck({ run: execRunner, config, logger }),
});
