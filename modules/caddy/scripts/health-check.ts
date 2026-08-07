/**
 * Caddy Health Check
 *
 * Verifies:
 * 1. Caddy service running (SSH)
 * 2. HTTPS certificate valid
 * 3. The served name resolves for in-fleet clients
 *
 * Deliberately NOT public reachability: every probe here runs on the
 * management host, behind the split-horizon resolver. celilo's `public_dns`
 * check is the one with a vantage point outside the fleet.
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

  // Renamed from `dns_resolution`, which it never was. This runs `dig` on the
  // management host, where the split-horizon resolver answers with an address
  // that is reachable in-zone — by design, and unrelated to what the public
  // internet resolves. It reported "pass" for all nine days that five public
  // names were dark (celilo#626), and it only ever looked at hostnames[0].
  //
  // What it genuinely proves is that the name resolves for clients INSIDE the
  // fleet, which is worth checking and is not nothing. So it keeps doing that
  // under a name that says so. Public reachability is celilo's `public_dns`
  // check, which resolves every registered name through an off-fleet resolver
  // — the one vantage point that can fail.
  if (fqdn) {
    logger.info(`Checking internal DNS for ${fqdn}...`);
    const dnsResult = run(`dig ${fqdn} A +short`);
    const resolved = dnsResult.ok && dnsResult.stdout.length > 0;
    checks.push({
      name: 'internal_dns_resolution',
      status: resolved ? 'pass' : 'warn',
      message: resolved
        ? `${fqdn} → ${dnsResult.stdout} (in-fleet view; public reachability is the public_dns check)`
        : `${fqdn} not resolving in-fleet (propagation pending)`,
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
