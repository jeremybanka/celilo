import { describe, expect, test } from 'bun:test';
import type { DeployedSystem } from '@celilo/capabilities';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import type { CaddyConfig } from '../celilo/types';
import { caddyHealthCheck } from './health-check';

const baseConfig = {
  hostname: 'www',
  hostnames: ['www.iamtheinternet.org'],
  acme_email: 'admin@iamtheinternet.org',
  acme_ca: '',
} as unknown as CaddyConfig;

const baseSystems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'www',
    ipv4_address: '10.0.20.5',
    zone: 'app',
    infrastructure: { type: 'container_service' },
  },
];

describe('caddyHealthCheck', () => {
  test('returns unhealthy when no system deployed', async () => {
    const { run } = createMockRunner([]);
    const logger = createSilentLogger();

    const result = await caddyHealthCheck({
      run,
      config: baseConfig,
      systems: [],
      logger,
    });

    expect(result.status).toBe('unhealthy');
    expect(result.checks).toEqual([
      { name: 'config', status: 'fail', message: 'No deployed system found' },
    ]);
  });

  test('uses the deployed system ipv4_address when SSHing', async () => {
    const { run, calls } = createMockRunner([
      {
        match: 'systemctl is-active caddy',
        result: { ok: true, stdout: 'active', stderr: '' },
      },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
      { match: 'dig ', result: { ok: true, stdout: '10.0.20.5', stderr: '' } },
    ]);
    const logger = createSilentLogger();

    await caddyHealthCheck({
      run,
      config: baseConfig,
      systems: baseSystems,
      logger,
    });

    expect(calls[0].cmd).toContain('root@10.0.20.5 ');
    expect(calls[0].cmd).not.toContain('/24');
  });

  test('healthy when service active, HTTP 200, DNS resolves', async () => {
    const { run } = createMockRunner([
      {
        match: 'systemctl is-active caddy',
        result: { ok: true, stdout: 'active', stderr: '' },
      },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
      { match: 'dig ', result: { ok: true, stdout: '1.2.3.4', stderr: '' } },
    ]);
    const logger = createSilentLogger();

    const result = await caddyHealthCheck({
      run,
      config: baseConfig,
      systems: baseSystems,
      logger,
    });

    expect(result.status).toBe('healthy');
    expect(result.checks.map((c) => c.status)).toEqual(['pass', 'pass', 'pass']);
  });

  test('accepts HTTP 308 (HTTPS redirect) as healthy', async () => {
    const { run } = createMockRunner([
      {
        match: 'systemctl is-active caddy',
        result: { ok: true, stdout: 'active', stderr: '' },
      },
      { match: 'curl -s', result: { ok: true, stdout: '308', stderr: '' } },
      { match: 'dig ', result: { ok: true, stdout: '1.2.3.4', stderr: '' } },
    ]);
    const logger = createSilentLogger();

    const result = await caddyHealthCheck({
      run,
      config: baseConfig,
      systems: baseSystems,
      logger,
    });

    expect(result.status).toBe('healthy');
    const http = result.checks.find((c) => c.name === 'http_responding');
    expect(http?.status).toBe('pass');
    expect(http?.message).toContain('308');
  });

  test('unhealthy when Caddy service is not active', async () => {
    const { run } = createMockRunner([
      {
        match: 'systemctl is-active caddy',
        result: { ok: false, stdout: 'inactive', stderr: '' },
      },
      { match: 'curl -s', result: { ok: true, stdout: '502', stderr: '' } },
      { match: 'dig ', result: { ok: true, stdout: '1.2.3.4', stderr: '' } },
    ]);
    const logger = createSilentLogger();

    const result = await caddyHealthCheck({
      run,
      config: baseConfig,
      systems: baseSystems,
      logger,
    });

    expect(result.status).toBe('unhealthy');
    const svc = result.checks.find((c) => c.name === 'caddy_running');
    expect(svc?.status).toBe('fail');
  });

  test('degraded (warn) when DNS fails to resolve', async () => {
    const { run } = createMockRunner([
      {
        match: 'systemctl is-active caddy',
        result: { ok: true, stdout: 'active', stderr: '' },
      },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
      { match: 'dig ', result: { ok: true, stdout: '', stderr: '' } },
    ]);
    const logger = createSilentLogger();

    const result = await caddyHealthCheck({
      run,
      config: baseConfig,
      systems: baseSystems,
      logger,
    });

    expect(result.status).toBe('degraded');
    // `internal_dns_resolution`, not `dns_resolution`: this dig runs on the
    // management host behind the split-horizon resolver, so it is evidence
    // about the in-fleet view and never about public reachability (#626).
    const dns = result.checks.find((c) => c.name === 'internal_dns_resolution');
    expect(dns?.status).toBe('warn');
    expect(dns?.message).toContain('propagation pending');
  });

  test('skips HTTP and DNS checks when hostnames empty', async () => {
    const { run } = createMockRunner([
      {
        match: 'systemctl is-active caddy',
        result: { ok: true, stdout: 'active', stderr: '' },
      },
    ]);
    const logger = createSilentLogger();
    const config = { ...baseConfig, hostnames: [] } as unknown as CaddyConfig;

    const result = await caddyHealthCheck({
      run,
      config,
      systems: baseSystems,
      logger,
    });

    expect(result.checks.map((c) => c.name)).toEqual(['caddy_running']);
    expect(result.status).toBe('healthy');
  });
});
