import { describe, expect, test } from 'bun:test';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import { caddyHealthCheck } from './health-check';
import type { CaddyConfig } from '../celilo/types';

const baseConfig = {
  hostname: 'www',
  primary_domain: 'iamtheinternet.org',
  acme_email: 'admin@iamtheinternet.org',
  acme_ca: '',
  target_ip: '10.0.20.5',
} as unknown as CaddyConfig;

describe('caddyHealthCheck', () => {
  test('returns unhealthy when container IP is missing', async () => {
    const { run } = createMockRunner([]);
    const logger = createSilentLogger();
    const config = { ...baseConfig, target_ip: '' } as unknown as CaddyConfig;

    const result = await caddyHealthCheck({ run, config, logger });

    expect(result.status).toBe('unhealthy');
    expect(result.checks).toEqual([
      { name: 'config', status: 'fail', message: 'No container IP configured' },
    ]);
  });

  test('strips CIDR suffix from target_ip before SSHing', async () => {
    const { run, calls } = createMockRunner([
      { match: 'systemctl is-active caddy', result: { ok: true, stdout: 'active', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
      { match: 'dig ', result: { ok: true, stdout: '10.0.20.5', stderr: '' } },
    ]);
    const logger = createSilentLogger();
    const config = { ...baseConfig, target_ip: '10.0.20.5/24' } as unknown as CaddyConfig;

    await caddyHealthCheck({ run, config, logger });

    expect(calls[0].cmd).toContain('root@10.0.20.5 ');
    expect(calls[0].cmd).not.toContain('/24');
  });

  test('healthy when service active, HTTP 200, DNS resolves', async () => {
    const { run } = createMockRunner([
      { match: 'systemctl is-active caddy', result: { ok: true, stdout: 'active', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
      { match: 'dig ', result: { ok: true, stdout: '1.2.3.4', stderr: '' } },
    ]);
    const logger = createSilentLogger();

    const result = await caddyHealthCheck({ run, config: baseConfig, logger });

    expect(result.status).toBe('healthy');
    expect(result.checks.map((c) => c.status)).toEqual(['pass', 'pass', 'pass']);
  });

  test('accepts HTTP 308 (HTTPS redirect) as healthy', async () => {
    const { run } = createMockRunner([
      { match: 'systemctl is-active caddy', result: { ok: true, stdout: 'active', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '308', stderr: '' } },
      { match: 'dig ', result: { ok: true, stdout: '1.2.3.4', stderr: '' } },
    ]);
    const logger = createSilentLogger();

    const result = await caddyHealthCheck({ run, config: baseConfig, logger });

    expect(result.status).toBe('healthy');
    const http = result.checks.find((c) => c.name === 'http_responding');
    expect(http?.status).toBe('pass');
    expect(http?.message).toContain('HTTPS redirect');
  });

  test('unhealthy when Caddy service is not active', async () => {
    const { run } = createMockRunner([
      { match: 'systemctl is-active caddy', result: { ok: false, stdout: 'inactive', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '502', stderr: '' } },
      { match: 'dig ', result: { ok: true, stdout: '1.2.3.4', stderr: '' } },
    ]);
    const logger = createSilentLogger();

    const result = await caddyHealthCheck({ run, config: baseConfig, logger });

    expect(result.status).toBe('unhealthy');
    const svc = result.checks.find((c) => c.name === 'caddy_running');
    expect(svc?.status).toBe('fail');
  });

  test('degraded (warn) when DNS fails to resolve', async () => {
    const { run } = createMockRunner([
      { match: 'systemctl is-active caddy', result: { ok: true, stdout: 'active', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
      { match: 'dig ', result: { ok: true, stdout: '', stderr: '' } },
    ]);
    const logger = createSilentLogger();

    const result = await caddyHealthCheck({ run, config: baseConfig, logger });

    expect(result.status).toBe('degraded');
    const dns = result.checks.find((c) => c.name === 'dns_resolution');
    expect(dns?.status).toBe('warn');
    expect(dns?.message).toContain('propagation pending');
  });

  test('skips HTTP and DNS checks when primary_domain missing', async () => {
    const { run } = createMockRunner([
      { match: 'systemctl is-active caddy', result: { ok: true, stdout: 'active', stderr: '' } },
    ]);
    const logger = createSilentLogger();
    const config = { ...baseConfig, primary_domain: '' } as unknown as CaddyConfig;

    const result = await caddyHealthCheck({ run, config, logger });

    expect(result.checks.map((c) => c.name)).toEqual(['caddy_running']);
    expect(result.status).toBe('healthy');
  });
});
