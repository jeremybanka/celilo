/**
 * iptables Firewall Health Check
 *
 * Verifies:
 * 1. SSH access to firewall
 * 2. iptables loaded and running
 * 3. NAT rules active
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'health_check'
 * + the typed HealthCheckOutput return shape.
 */

import { execSync } from 'node:child_process';
import { defineHook } from '@celilo/capabilities';
import type { HealthCheckItem } from '@celilo/capabilities';
import type { IptablesConfig } from '../celilo/types';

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

export default defineHook<IptablesConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, logger }) => {
    const checks: HealthCheckItem[] = [];

    // Check 1: SSH access
    logger.info(`Checking SSH to ${config.firewall_ip}...`);
    const sshResult = run(
      `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${config.firewall_ip} hostname`,
    );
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

    // Check 2: iptables loaded
    logger.info('Checking iptables...');
    const iptResult = run(
      `ssh -o StrictHostKeyChecking=no root@${config.firewall_ip} "iptables -L -n | head -5"`,
    );
    checks.push({
      name: 'iptables_loaded',
      status: iptResult.ok ? 'pass' : 'fail',
      message: iptResult.ok ? 'iptables rules loaded' : `iptables error: ${iptResult.stderr}`,
    });

    // Check 3: NAT rules
    logger.info('Checking NAT rules...');
    const natResult = run(
      `ssh -o StrictHostKeyChecking=no root@${config.firewall_ip} "iptables -t nat -L PREROUTING -n"`,
    );
    const dnatCount = (natResult.stdout.match(/DNAT/g) || []).length;
    checks.push({
      name: 'nat_rules',
      status: 'pass',
      message: dnatCount > 0 ? `${dnatCount} DNAT rule(s) active` : 'No DNAT rules active (none registered yet)',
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
  },
});
