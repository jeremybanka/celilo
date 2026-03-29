/**
 * dns-external Health Check
 *
 * Verifies the DNS infrastructure is working:
 * 1. Knot DNS service running on the VPS (via SSH)
 * 2. SOA record served for the primary domain (dig from management machine)
 * 3. NS records propagated to public DNS (dig @8.8.8.8)
 */

import { execSync } from 'node:child_process';
import type { HookContext } from '../../../backend/src/hooks/types';

interface HealthCheckItem {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  message: string;
  details?: string;
}

function runCommand(
  cmd: string,
  timeoutMs = 10000,
): { success: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execSync(cmd, {
      encoding: 'utf-8',
      timeout: timeoutMs,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    return { success: true, stdout, stderr: '' };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    return {
      success: false,
      stdout: (err.stdout || '').toString().trim(),
      stderr: (err.stderr || err.message || '').toString().trim(),
    };
  }
}

export default async function healthCheck(
  context: HookContext,
): Promise<{ status: string; checks: HealthCheckItem[] }> {
  const config = context.config as Record<string, string>;
  const { logger } = context;
  const ip = config['ip.primary'] || config.ip_primary || '';
  const primaryDomain =
    config.primary_domain ||
    config.registrar_primary_domain ||
    '';
  const checks: HealthCheckItem[] = [];

  if (!ip) {
    return {
      status: 'unhealthy',
      checks: [{ name: 'config', status: 'fail', message: 'No IP address configured' }],
    };
  }

  logger.info(`Checking dns-external at ${ip}...`);

  // Check 1: Knot DNS service running (SSH)
  logger.info('Checking Knot DNS service...');
  const knotStatus = runCommand(
    `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${ip} systemctl is-active knot`,
  );
  checks.push({
    name: 'knot_running',
    status: knotStatus.stdout === 'active' ? 'pass' : 'fail',
    message:
      knotStatus.stdout === 'active'
        ? 'Knot DNS is active'
        : `Knot DNS status: ${knotStatus.stdout || knotStatus.stderr}`,
  });

  // Check 2: SOA record served (dig the VPS directly)
  if (primaryDomain) {
    logger.info(`Checking SOA for ${primaryDomain}...`);
    const soaResult = runCommand(`dig ${primaryDomain} SOA +short @${ip}`);
    const soaServed = soaResult.success && soaResult.stdout.length > 0;
    checks.push({
      name: 'soa_serving',
      status: soaServed ? 'pass' : 'fail',
      message: soaServed
        ? `SOA: ${soaResult.stdout.split('\n')[0]}`
        : `Knot not serving SOA for ${primaryDomain}`,
      details: soaServed ? undefined : soaResult.stderr,
    });

    // Check 3: NS propagation (query Google DNS)
    logger.info('Checking NS propagation...');
    const nsResult = runCommand(`dig ${primaryDomain} NS +short @8.8.8.8`);
    const nsLines = nsResult.stdout.split('\n').filter((l) => l.length > 0);
    const propagated = nsLines.some((l) => l.includes('ns1'));
    checks.push({
      name: 'ns_propagated',
      status: propagated ? 'pass' : 'warn',
      message: propagated
        ? `NS: ${nsLines.join(', ')}`
        : 'NS records not yet propagated (can take up to 48h)',
      details: propagated ? undefined : `Current NS from Google: ${nsLines.join(', ') || '(none)'}`,
    });
  }

  // Check 4: DNS port listening (SSH)
  logger.info('Checking DNS port...');
  const portCheck = runCommand(
    `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${ip} "ss -tlnp | grep :53"`,
  );
  checks.push({
    name: 'dns_port',
    status: portCheck.success && portCheck.stdout.includes(':53') ? 'pass' : 'fail',
    message:
      portCheck.success && portCheck.stdout.includes(':53')
        ? 'Port 53 is listening'
        : 'Port 53 is not listening',
  });

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const status = hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy';

  logger.success(`Health: ${status} (${checks.filter((c) => c.status === 'pass').length}/${checks.length} pass)`);

  return { status, checks };
}
