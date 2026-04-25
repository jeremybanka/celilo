/**
 * Technitium DNS Health Check
 *
 * Verifies:
 * 1. Technitium service running (SSH)
 * 2. DNS port 53 responding
 * 3. Web UI / API responding on port 5380
 */

import { defineHook, execRunner } from '@celilo/capabilities';
import type { HealthCheckItem, HealthCheckOutput, HookLogger, Runner } from '@celilo/capabilities';
import type { TechnitiumConfig } from '../celilo/types';

export interface TechnitiumHealthDeps {
  run: Runner;
  config: TechnitiumConfig;
  logger: HookLogger;
}

export async function technitiumHealthCheck(
  deps: TechnitiumHealthDeps,
): Promise<HealthCheckOutput> {
  const { run, config, logger } = deps;
  const checks: HealthCheckItem[] = [];

  const looseConfig = config as unknown as Record<string, unknown>;
  const containerIp = String(looseConfig.target_ip || '').split('/')[0];

  if (!containerIp) {
    return {
      status: 'unhealthy',
      checks: [{ name: 'config', status: 'fail', message: 'No container IP configured' }],
    };
  }

  logger.info('Checking Technitium DNS service...');
  const svcResult = run(
    `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} systemctl is-active dns`,
  );
  checks.push({
    name: 'technitium_running',
    status: svcResult.stdout === 'active' ? 'pass' : 'fail',
    message:
      svcResult.stdout === 'active'
        ? 'Technitium DNS is active'
        : `Technitium status: ${svcResult.stdout || svcResult.stderr}`,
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
  handler: async ({ config, logger }) =>
    technitiumHealthCheck({ run: execRunner, config, logger }),
});
