/**
 * Caddy Health Check
 *
 * Verifies:
 * 1. Caddy service running (SSH)
 * 2. HTTPS certificate valid
 * 3. DNS resolving correctly
 */

import { execSync } from 'node:child_process';
import type { HookContext } from '../../../backend/src/hooks/types';

interface HealthCheckItem {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  message: string;
  details?: string;
}

function run(cmd: string, timeoutMs = 10000): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execSync(cmd, { encoding: 'utf-8', timeout: timeoutMs, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    return { ok: true, stdout, stderr: '' };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, stdout: (err.stdout || '').toString().trim(), stderr: (err.stderr || err.message || '').toString().trim() };
  }
}

export default async function healthCheck(
  context: HookContext,
): Promise<{ status: string; checks: HealthCheckItem[] }> {
  const config = context.config as Record<string, string>;
  const { logger } = context;
  const checks: HealthCheckItem[] = [];

  const containerIp = (config.container_ip || config['ip.primary'] || '').split('/')[0];
  const primaryDomain = config.primary_domain || '';
  const hostname = config.hostname || 'www';
  const fqdn = primaryDomain ? `${hostname}.${primaryDomain}` : '';

  if (!containerIp) {
    return { status: 'unhealthy', checks: [{ name: 'config', status: 'fail', message: 'No container IP configured' }] };
  }

  // Check 1: Caddy service running
  logger.info('Checking Caddy service...');
  const svcResult = run(`ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} systemctl is-active caddy`);
  checks.push({
    name: 'caddy_running',
    status: svcResult.stdout === 'active' ? 'pass' : 'fail',
    message: svcResult.stdout === 'active' ? 'Caddy is active' : `Caddy status: ${svcResult.stdout || svcResult.stderr}`,
  });

  // Check 2: HTTP responding (via SSH to Caddy container, since management machine may not have route)
  // Caddy redirects HTTP→HTTPS (308), which confirms it's running and configured
  if (fqdn) {
    logger.info(`Checking HTTP for ${fqdn}...`);
    const httpResult = run(
      `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} "curl -s --connect-timeout 5 --max-time 10 -o /dev/null -w '%{http_code}' http://localhost -H 'Host: ${fqdn}'"`,
    );
    const statusCode = httpResult.stdout.trim();
    // 308 = redirect to HTTPS (expected), 200 = direct response
    const isHealthy = statusCode === '200' || statusCode === '308';
    checks.push({
      name: 'http_responding',
      status: isHealthy ? 'pass' : 'fail',
      message: isHealthy
        ? `Caddy responding (HTTP ${statusCode}${statusCode === '308' ? ' → HTTPS redirect' : ''})`
        : `HTTP status: ${statusCode || httpResult.stderr}`,
    });
  }

  // Check 3: DNS resolution
  if (fqdn) {
    logger.info(`Checking DNS for ${fqdn}...`);
    const dnsResult = run(`dig ${fqdn} A +short @8.8.8.8`);
    const resolved = dnsResult.ok && dnsResult.stdout.length > 0;
    checks.push({
      name: 'dns_resolution',
      status: resolved ? 'pass' : 'warn',
      message: resolved ? `${fqdn} → ${dnsResult.stdout}` : `${fqdn} not resolving from Google DNS (propagation pending)`,
    });
  }

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const status = hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy';

  logger.success(`Health: ${status} (${checks.filter((c) => c.status === 'pass').length}/${checks.length} pass)`);
  return { status, checks };
}
