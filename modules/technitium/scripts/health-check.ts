/**
 * Technitium DNS Health Check
 *
 * Verifies:
 * 1. Technitium service running (SSH)
 * 2. DNS port 53 responding
 * 3. Web UI / API responding on port 5380
 */

import { defineHook, execRunner, probe } from '@celilo/capabilities';
import type {
  DeployedSystem,
  HealthCheckItem,
  HealthCheckOutput,
  HookLogger,
  Runner,
} from '@celilo/capabilities';
import type { TechnitiumConfig } from '../celilo/types';

export interface TechnitiumHealthDeps {
  run: Runner;
  config: TechnitiumConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
}

export async function technitiumHealthCheck(
  deps: TechnitiumHealthDeps,
): Promise<HealthCheckOutput> {
  const { run, systems, logger } = deps;
  const checks: HealthCheckItem[] = [];

  const system = systems[0];
  if (!system) {
    return {
      status: 'unhealthy',
      checks: [{ name: 'config', status: 'fail', message: 'No deployed system found' }],
    };
  }
  const containerIp = system.ipv4_address;

  logger.info('Checking Technitium DNS service...');
  const svc = probe(system, { kind: 'systemd', unit: 'dns' }, run);
  checks.push({
    name: 'technitium_running',
    status: svc.healthy ? 'pass' : 'fail',
    message: svc.healthy ? 'Technitium DNS is active' : svc.detail,
  });

  logger.info('Checking DNS resolution...');
  const dnsResult = run(`dig @${containerIp} version.server CH TXT +short +time=5`);
  checks.push({
    name: 'dns_responding',
    status: dnsResult.ok ? 'pass' : 'fail',
    message: dnsResult.ok
      ? `DNS port 53 responding: ${dnsResult.stdout || 'OK'}`
      : `DNS not responding: ${dnsResult.stderr}`,
  });

  logger.info('Checking web API...');
  const apiResult = run(
    `curl -s --connect-timeout 5 --max-time 10 -o /dev/null -w '%{http_code}' http://${containerIp}:5380/`,
  );
  const statusCode = apiResult.stdout.trim();
  const apiOk = statusCode === '200' || statusCode === '302';
  checks.push({
    name: 'api_responding',
    status: apiOk ? 'pass' : 'fail',
    message: apiOk
      ? `Web UI responding (HTTP ${statusCode})`
      : `Web UI status: ${statusCode || apiResult.stderr}`,
  });

  const hasFail = checks.some((c) => c.status === 'fail');
  const status = hasFail ? 'unhealthy' : 'healthy';

  logger.success(
    `Health: ${status} (${checks.filter((c) => c.status === 'pass').length}/${checks.length} pass)`,
  );
  return { status, checks };
}

export default defineHook<TechnitiumConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, systems, logger }) =>
    technitiumHealthCheck({ run: execRunner, config, systems, logger }),
});
