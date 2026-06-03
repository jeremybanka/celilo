import { describe, expect, test } from 'bun:test';
import type { DeployedSystem } from '@celilo/capabilities';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import { technitiumHealthCheck } from './health-check';
import type { TechnitiumConfig } from '../celilo/types';

const baseConfig = {
  hostname: 'dns',
  domain: 'example.org',
  upstream_dns: '1.1.1.1',
} as unknown as TechnitiumConfig;

const baseSystems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'dns',
    ipv4_address: '10.0.10.5',
    zone: 'internal',
    infrastructure: { type: 'container_service' },
  },
];

describe('technitiumHealthCheck', () => {
  test('returns unhealthy when no system is deployed', async () => {
    const { run } = createMockRunner([]);

    const result = await technitiumHealthCheck({
      run,
      config: baseConfig,
      systems: [],
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    expect(result.checks).toEqual([
      { name: 'config', status: 'fail', message: 'No deployed system found' },
    ]);
  });

  test('uses the deployed system ipv4_address (already CIDR-stripped)', async () => {
    const { run, calls } = createMockRunner([
      { match: 'systemctl is-active dns', result: { ok: true, stdout: 'active', stderr: '' } },
      { match: 'dig @', result: { ok: true, stdout: 'Technitium', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
    ]);

    await technitiumHealthCheck({
      run,
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
    });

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
      systems: baseSystems,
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
      systems: baseSystems,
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
      systems: baseSystems,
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
      systems: baseSystems,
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
      systems: baseSystems,
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    const api = result.checks.find((c) => c.name === 'api_responding');
    expect(api?.status).toBe('fail');
  });
});
