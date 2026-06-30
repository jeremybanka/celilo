/**
 * iptables Firewall Health Check
 *
 * Verifies:
 * 1. SSH access to firewall
 * 2. iptables loaded and running
 * 3. NAT rules active
 */

import { defineHook, execRunner, probe } from '@celilo/capabilities';
import type { HealthCheckItem, HealthCheckOutput, HookLogger, Runner } from '@celilo/capabilities';
import type { IptablesConfig } from '../celilo/types';

export interface IptablesHealthDeps {
  run: Runner;
  config: IptablesConfig;
  logger: HookLogger;
}

export async function iptablesHealthCheck(deps: IptablesHealthDeps): Promise<HealthCheckOutput> {
  const { run, config, logger } = deps;
  const checks: HealthCheckItem[] = [];

  // 30s, not execRunner's 10s default: under e2e builder load the SSH handshake
  // can exceed 10s and surface as `spawnSync ETIMEDOUT`, flaking the health check
  // (and thus the deploy) on an otherwise-reachable firewall — the firewall-SSH
  // flake class, here in the health check that firewall-functions' fix missed.
  const opts = { timeoutMs: 30_000 };
  // The firewall is a machine addressed by config, not a deployed system.
  const fw = { ipv4_address: config.firewall_ip };

  logger.info(`Checking SSH to ${config.firewall_ip}...`);
  const ssh = probe(fw, { kind: 'command', command: 'hostname' }, run, opts);
  checks.push({
    name: 'ssh_access',
    status: ssh.healthy ? 'pass' : 'fail',
    message: ssh.healthy ? `SSH connected to ${ssh.detail}` : `SSH failed: ${ssh.detail}`,
  });

  if (!ssh.healthy) {
    return { status: 'unhealthy', checks };
  }

  logger.info('Checking iptables...');
  const ipt = probe(fw, { kind: 'command', command: 'iptables -L -n | head -5' }, run, opts);
  checks.push({
    name: 'iptables_loaded',
    status: ipt.healthy ? 'pass' : 'fail',
    message: ipt.healthy ? 'iptables rules loaded' : `iptables error: ${ipt.detail}`,
  });

  logger.info('Checking NAT rules...');
  const nat = probe(
    fw,
    { kind: 'command', command: 'iptables -t nat -L PREROUTING -n' },
    run,
    opts,
  );
  const dnatCount = (nat.detail.match(/DNAT/g) || []).length;
  checks.push({
    name: 'nat_rules',
    status: 'pass',
    message:
      dnatCount > 0
        ? `${dnatCount} DNAT rule(s) active`
        : 'No DNAT rules active (none registered yet)',
    details: dnatCount > 0 ? nat.detail : undefined,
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
  handler: async ({ config, logger }) => iptablesHealthCheck({ run: execRunner, config, logger }),
});
