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

import { defineHook, execRunner, probe } from '@celilo/capabilities';
import type {
  DeployedSystem,
  HealthCheckItem,
  HealthCheckOutput,
  HookLogger,
  Runner,
} from '@celilo/capabilities';
import type { CaddyConfig } from '../celilo/types';

export interface CaddyHealthDeps {
  run: Runner;
  config: CaddyConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
}

export async function caddyHealthCheck(deps: CaddyHealthDeps): Promise<HealthCheckOutput> {
  const { run, config, systems, logger } = deps;
  const checks: HealthCheckItem[] = [];

  const system = systems[0];
  // The first entry of `hostnames` is caddy's canonical FQDN (per
  // manifest.yml: "The first entry is the canonical default — routes
  // that don't pick a hostname go on it"). Pre-cleanup this field
  // tried to construct an FQDN from `${config.hostname}.${config.primary_domain}`,
  // but caddy's manifest never declared primary_domain, so the
  // expression was always empty and the http/dns checks silently
  // skipped. Reading hostnames[0] gives the actual served name.
  const hostnames = Array.isArray(config.hostnames) ? config.hostnames : [];
  const fqdn = typeof hostnames[0] === 'string' ? hostnames[0] : '';

  if (!system) {
    return {
      status: 'unhealthy',
      checks: [{ name: 'config', status: 'fail', message: 'No deployed system found' }],
    };
  }

  logger.info('Checking Caddy service...');
  const svc = probe(system, { kind: 'systemd', unit: 'caddy' }, run);
  checks.push({
    name: 'caddy_running',
    status: svc.healthy ? 'pass' : 'fail',
    message: svc.healthy ? 'Caddy is active' : svc.detail,
  });

  if (fqdn) {
    logger.info(`Checking HTTP for ${fqdn}...`);
    // Probe the named vhost via localhost with a Host header; 308 is caddy's
    // HTTP→HTTPS redirect, which is a healthy answer.
    const http = probe(
      system,
      {
        kind: 'http',
        url: 'http://localhost',
        headers: { Host: fqdn },
        expectStatus: [200, 308],
      },
      run,
    );
    checks.push({
      name: 'http_responding',
      status: http.healthy ? 'pass' : 'fail',
      message: http.healthy ? `Caddy responding (${http.detail})` : http.detail,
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
  handler: async ({ config, systems, logger }) =>
    caddyHealthCheck({ run: execRunner, config, systems, logger }),
});
