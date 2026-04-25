import { describe, expect, test } from 'bun:test';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import { technitiumHealthCheck } from './health-check';
import type { TechnitiumConfig } from '../celilo/types';

const baseConfig = {
  hostname: 'dns',
  primary_zone: 'example.org',
  upstream_dns: '1.1.1.1',
  target_ip: '10.0.10.5',
} as unknown as TechnitiumConfig;

describe('technitiumHealthCheck', () => {
  test('returns unhealthy when target_ip is missing', async () => {
    const { run } = createMockRunner([]);
    const config = { ...baseConfig, target_ip: '' } as unknown as TechnitiumConfig;

    const result = await technitiumHealthCheck({
      run,
      config,
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    expect(result.checks).toEqual([
      { name: 'config', status: 'fail', message: 'No container IP configured' },
    ]);
  });

  test('strips CIDR suffix from target_ip', async () => {
    const { run, calls } = createMockRunner([
      { match: 'systemctl is-active dns', result: { ok: true, stdout: 'active', stderr: '' } },
      { match: 'dig @', result: { ok: true, stdout: 'Technitium', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
    ]);
    const config = { ...baseConfig, target_ip: '10.0.10.5/24' } as unknown as TechnitiumConfig;

    await technitiumHealthCheck({ run, config, logger: createSilentLogger() });

    expect(calls.every((c) => !c.cmd.includes('/24'))).toBe(true);
    expect(calls[0].cmd).toContain('root@10.0.10.5 ');
  });

  test('healthy when service active, DNS responds, API returns 200', async () => {
    const { run } = createMockRunner([
      { match: 'systemctl is-active dns', result: { ok: true, stdout: 'active', stderr: '' } },
      { match: 'dig @', result: { ok: true, stdout: 'Technitium', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
    ]);

    const result = await technitiumHealthCheck({
      run,
      config: baseConfig,
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('healthy');
    expect(result.checks.map((c) => c.status)).toEqual(['pass', 'pass', 'pass']);
  });

  test('treats HTTP 302 as healthy (default Technitium web redirect)', async () => {
    const { run } = createMockRunner([
      { match: 'systemctl is-active dns', result: { ok: true, stdout: 'active', stderr: '' } },
      { match: 'dig @', result: { ok: true, stdout: 'ok', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '302', stderr: '' } },
    ]);

    const result = await technitiumHealthCheck({
      run,
      config: baseConfig,
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('healthy');
  });

  test('unhealthy when service not active', async () => {
    const { run } = createMockRunner([
      { match: 'systemctl is-active dns', result: { ok: false, stdout: 'inactive', stderr: '' } },
      { match: 'dig @', result: { ok: true, stdout: 'ok', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
    ]);

    const result = await technitiumHealthCheck({
      run,
      config: baseConfig,
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
  });

  test('unhealthy when DNS port does not respond', async () => {
    const { run } = createMockRunner([
      { match: 'systemctl is-active dns', result: { ok: true, stdout: 'active', stderr: '' } },
      { match: 'dig @', result: { ok: false, stdout: '', stderr: 'timed out' } },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
    ]);

    const result = await technitiumHealthCheck({
      run,
      config: baseConfig,
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    const dns = result.checks.find((c) => c.name === 'dns_responding');
    expect(dns?.status).toBe('fail');
    expect(dns?.message).toContain('timed out');
  });

  test('unhealthy when web API returns unexpected status', async () => {
    const { run } = createMockRunner([
      { match: 'systemctl is-active dns', result: { ok: true, stdout: 'active', stderr: '' } },
      { match: 'dig @', result: { ok: true, stdout: 'ok', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '500', stderr: '' } },
    ]);

    const result = await technitiumHealthCheck({
      run,
      config: baseConfig,
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    const api = result.checks.find((c) => c.name === 'api_responding');
    expect(api?.status).toBe('fail');
  });
});
