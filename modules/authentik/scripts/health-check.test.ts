import { describe, expect, test } from 'bun:test';
import {
  createMockFetcher,
  createMockRunner,
  createSilentLogger,
} from '@celilo/capabilities';
import { authentikHealthCheck, parseDockerComposePs } from './health-check';
import type { AuthentikConfig } from '../celilo/types';

const baseConfig = {
  hostname: 'authentik',
  admin_email: 'admin@x.org',
  authentik_version: '2024.6',
  target_ip: '10.0.20.5',
} as unknown as AuthentikConfig;

const baseSecrets = { authentik_bootstrap_token: 'tok' };

describe('parseDockerComposePs', () => {
  test('detects all three services running (docker compose ps text format)', () => {
    const output = [
      'authentik-server-1     Up 2 minutes',
      'authentik-postgresql-1 Up 2 minutes',
      'authentik-redis-1      Up 2 minutes',
    ].join('\n');
    expect(parseDockerComposePs(output)).toEqual({
      serverRunning: true,
      postgresRunning: true,
      redisRunning: true,
    });
  });

  test('detects partial outage (redis down)', () => {
    const output = [
      'authentik-server-1     Up 2 minutes',
      'authentik-postgresql-1 Up 2 minutes',
      // redis not mentioned
    ].join('\n');
    expect(parseDockerComposePs(output).redisRunning).toBe(false);
  });
});

describe('authentikHealthCheck', () => {
  test('returns unhealthy immediately when target_ip is missing', async () => {
    const { run } = createMockRunner([]);
    const { fetch } = createMockFetcher([]);
    const config = { ...baseConfig, target_ip: '' } as unknown as AuthentikConfig;

    const result = await authentikHealthCheck({
      run,
      fetchImpl: fetch,
      config,
      secrets: baseSecrets,
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    expect(result.checks).toEqual([
      { name: 'config', status: 'fail', message: 'No container IP configured' },
    ]);
  });

  test('strips CIDR from target_ip before SSHing', async () => {
    const { run, calls: runCalls } = createMockRunner([
      { match: 'docker compose', result: { ok: true, stdout: 'server Up\npostgresql Up\nredis Up', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
    ]);
    const { fetch } = createMockFetcher([{ match: '/api/v3/admin/version/', status: 200 }]);
    const config = { ...baseConfig, target_ip: '10.0.20.5/24' } as unknown as AuthentikConfig;

    await authentikHealthCheck({
      run,
      fetchImpl: fetch,
      config,
      secrets: baseSecrets,
      logger: createSilentLogger(),
    });

    expect(runCalls.every((c) => !c.cmd.includes('/24'))).toBe(true);
  });

  test('healthy when API, all docker containers, and web UI respond', async () => {
    const { run } = createMockRunner([
      {
        match: 'docker compose',
        result: { ok: true, stdout: 'server Up 5m\npostgresql Up 5m\nredis Up 5m', stderr: '' },
      },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
    ]);
    const { fetch, calls } = createMockFetcher([
      { match: '/api/v3/admin/version/', status: 200, body: '{"version":"2024.6"}' },
    ]);

    const result = await authentikHealthCheck({
      run,
      fetchImpl: fetch,
      config: baseConfig,
      secrets: baseSecrets,
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('healthy');
    expect(result.checks.map((c) => c.name)).toEqual([
      'authentik_api',
      'docker_server',
      'docker_postgresql',
      'docker_redis',
      'web_ui',
    ]);
    // token should be sent as Bearer
    expect(
      (calls[0].init?.headers as Record<string, string>)?.Authorization,
    ).toBe('Bearer tok');
  });

  test('no Authorization header sent when bootstrap token is empty', async () => {
    const { run } = createMockRunner([
      { match: 'docker compose', result: { ok: true, stdout: 'server Up\npostgresql Up\nredis Up', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
    ]);
    const { fetch, calls } = createMockFetcher([
      { match: '/api/v3/admin/version/', status: 200 },
    ]);

    await authentikHealthCheck({
      run,
      fetchImpl: fetch,
      config: baseConfig,
      secrets: { authentik_bootstrap_token: '' },
      logger: createSilentLogger(),
    });

    expect((calls[0].init?.headers as Record<string, string>)?.Authorization).toBeUndefined();
  });

  test('API check fails when fetch throws', async () => {
    const { run } = createMockRunner([
      { match: 'docker compose', result: { ok: true, stdout: 'server Up\npostgresql Up\nredis Up', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
    ]);
    const { fetch } = createMockFetcher([]); // no matching response -> throws

    const result = await authentikHealthCheck({
      run,
      fetchImpl: fetch,
      config: baseConfig,
      secrets: baseSecrets,
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    const api = result.checks.find((c) => c.name === 'authentik_api');
    expect(api?.status).toBe('fail');
    expect(api?.message).toContain('API unreachable');
  });

  test('reports docker_containers fail when SSH fails (no per-service breakdown)', async () => {
    const { run } = createMockRunner([
      { match: 'docker compose', result: { ok: false, stdout: '', stderr: 'ssh: Connection closed' } },
      { match: 'curl -s', result: { ok: true, stdout: '200', stderr: '' } },
    ]);
    const { fetch } = createMockFetcher([
      { match: '/api/v3/admin/version/', status: 200 },
    ]);

    const result = await authentikHealthCheck({
      run,
      fetchImpl: fetch,
      config: baseConfig,
      secrets: baseSecrets,
      logger: createSilentLogger(),
    });

    const docker = result.checks.find((c) => c.name === 'docker_containers');
    expect(docker?.status).toBe('fail');
    expect(docker?.message).toContain('ssh: Connection closed');
    // No per-service entries when docker call itself failed
    expect(result.checks.find((c) => c.name === 'docker_server')).toBeUndefined();
  });

  test('web UI accepts 301/302 redirects as healthy', async () => {
    const { run } = createMockRunner([
      { match: 'docker compose', result: { ok: true, stdout: 'server Up\npostgresql Up\nredis Up', stderr: '' } },
      { match: 'curl -s', result: { ok: true, stdout: '302', stderr: '' } },
    ]);
    const { fetch } = createMockFetcher([{ match: '/api/v3/admin/version/', status: 200 }]);

    const result = await authentikHealthCheck({
      run,
      fetchImpl: fetch,
      config: baseConfig,
      secrets: baseSecrets,
      logger: createSilentLogger(),
    });

    const web = result.checks.find((c) => c.name === 'web_ui');
    expect(web?.status).toBe('pass');
  });
});
