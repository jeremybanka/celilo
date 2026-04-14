/**
 * Technitium DNS Health Check
 *
 * Verifies:
 * 1. Technitium service running (SSH)
 * 2. DNS port 53 responding
 * 3. Web UI / API responding on port 5380
 */

import { execSync } from 'node:child_process';
import { defineHook } from '@celilo/capabilities';
import type { HealthCheckItem } from '@celilo/capabilities';
import type { TechnitiumConfig } from '../conductor/types';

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

export default defineHook<TechnitiumConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, logger }) => {
    const checks: HealthCheckItem[] = [];

    const looseConfig = config as unknown as Record<string, unknown>;
    const containerIp = String(looseConfig.container_ip || '').split('/')[0];

    if (!containerIp) {
      return {
        status: 'unhealthy',
        checks: [{ name: 'config', status: 'fail', message: 'No container IP configured' }],
      };
    }

    // Check 1: Technitium service running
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

    // Check 2: DNS port 53 responding
    logger.info('Checking DNS resolution...');
    const dnsResult = run(
      `dig @${containerIp} version.server CH TXT +short +time=5`,
    );
    checks.push({
      name: 'dns_responding',
      status: dnsResult.ok ? 'pass' : 'fail',
      message: dnsResult.ok
        ? `DNS port 53 responding: ${dnsResult.stdout || 'OK'}`
        : `DNS not responding: ${dnsResult.stderr}`,
    });

    // Check 3: API / Web UI responding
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
  },
});
