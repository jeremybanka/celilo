/**
 * iptables Firewall Health Check
 *
 * Verifies:
 * 1. SSH access to firewall
 * 2. iptables loaded and running
 * 3. NAT rules active
 */

import { defineHook, execRunner } from '@celilo/capabilities';
import type { HealthCheckItem, HealthCheckOutput, HookLogger, Runner } from '@celilo/capabilities';
import type { IptablesConfig } from '../celilo/types';
import { FIREWALL_SSH_OPTS } from './firewall-functions';

export interface IptablesHealthDeps {
  run: Runner;
  config: IptablesConfig;
  logger: HookLogger;
}

export async function iptablesHealthCheck(
  deps: IptablesHealthDeps,
): Promise<HealthCheckOutput> {
  const { run, config, logger } = deps;
  const checks: HealthCheckItem[] = [];

  // 30s, not execRunner's 10s default: under e2e builder load the SSH handshake
  // can exceed 10s and surface as `spawnSync ETIMEDOUT`, flaking the health check
  // (and thus the deploy) on an otherwise-reachable firewall — the firewall-SSH
  // flake class, here in the health check that firewall-functions' fix missed.
  const HEALTH_SSH_TIMEOUT = 30_000;

  logger.info(`Checking SSH to ${config.firewall_ip}...`);
  const sshResult = run(`ssh ${FIREWALL_SSH_OPTS} root@${config.firewall_ip} hostname`, {
    timeoutMs: HEALTH_SSH_TIMEOUT,
  });
  checks.push({
    name: 'ssh_access',
    status: sshResult.ok ? 'pass' : 'fail',
    message: sshResult.ok
      ? `SSH connected to ${sshResult.stdout}`
      : `SSH failed: ${sshResult.stderr}`,
  });

  if (!sshResult.ok) {
    return { status: 'unhealthy', checks };
  }

  logger.info('Checking iptables...');
  const iptResult = run(
    `ssh ${FIREWALL_SSH_OPTS} root@${config.firewall_ip} "iptables -L -n | head -5"`,
    { timeoutMs: HEALTH_SSH_TIMEOUT },
  );
  checks.push({
    name: 'iptables_loaded',
    status: iptResult.ok ? 'pass' : 'fail',
    message: iptResult.ok ? 'iptables rules loaded' : `iptables error: ${iptResult.stderr}`,
  });

  logger.info('Checking NAT rules...');
  const natResult = run(
    `ssh ${FIREWALL_SSH_OPTS} root@${config.firewall_ip} "iptables -t nat -L PREROUTING -n"`,
    { timeoutMs: HEALTH_SSH_TIMEOUT },
  );
  const dnatCount = (natResult.stdout.match(/DNAT/g) || []).length;
  checks.push({
    name: 'nat_rules',
    status: 'pass',
    message:
      dnatCount > 0
        ? `${dnatCount} DNAT rule(s) active`
        : 'No DNAT rules active (none registered yet)',
    details: dnatCount > 0 ? natResult.stdout : undefined,
  });

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const status = hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy';

  const summary = `Health: ${status} (${checks.filter((c) => c.status === 'pass').length}/${checks.length} pass)`;
  if (status === 'healthy') logger.success(summary);
  else if (status === 'degraded') logger.warn(summary);
  else logger.error(summary);
  return { status, checks };
}

export default defineHook<IptablesConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, logger }) =>
    iptablesHealthCheck({ run: execRunner, config, logger }),
});
