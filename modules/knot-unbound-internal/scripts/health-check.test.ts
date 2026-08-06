import { describe, expect, test } from 'bun:test';
import type { DeployedSystem } from '@celilo/capabilities';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import type { KnotUnboundInternalConfig } from '../celilo/types';
import { knotHealthCheck } from './health-check';

const baseConfig = {
  domain: 'example.org',
} as unknown as KnotUnboundInternalConfig;

const baseSystems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'dns',
    ipv4_address: '10.0.10.5',
    zone: 'internal',
    infrastructure: { type: 'container_service' },
  },
];

describe('knotHealthCheck', () => {
  test('throws when no system deployed', async () => {
    const { run } = createMockRunner([]);

    await expect(
      knotHealthCheck({ run, config: baseConfig, systems: [], logger: createSilentLogger() }),
    ).rejects.toThrow('No deployed system found');
  });

  test('uses the deployed system ipv4_address', async () => {
    const { run, calls } = createMockRunner([
      { match: '-p 5353', result: { ok: true, stdout: 'soa', stderr: '' } },
      { match: 'dig @', result: { ok: true, stdout: 'soa', stderr: '' } },
    ]);

    await knotHealthCheck({
      run,
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
    });

    expect(calls[0].cmd).toContain('@10.0.10.5 ');
    expect(calls[0].cmd).not.toContain('/24');
  });

  test('queries Knot on :5353 then Unbound on :53', async () => {
    const { run, calls } = createMockRunner([
      { match: '-p 5353', result: { ok: true, stdout: 'soa', stderr: '' } },
      {
        match: /^dig @10\.0\.10\.5 example\.org\. SOA/,
        result: { ok: true, stdout: 'soa', stderr: '' },
      },
    ]);

    await knotHealthCheck({
      run,
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
    });

    expect(calls).toHaveLength(2);
    expect(calls[0].cmd).toContain('-p 5353');
    expect(calls[1].cmd).not.toContain('-p 5353');
  });

  test('throws when Knot does not respond', async () => {
    const { run } = createMockRunner([
      { match: '-p 5353', result: { ok: false, stdout: '', stderr: 'timeout' } },
    ]);

    await expect(
      knotHealthCheck({
        run,
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
      }),
    ).rejects.toThrow(/Knot DNS at 10\.0\.10\.5:5353 is not responding/);
  });

  test('throws when Unbound does not respond', async () => {
    const { run } = createMockRunner([
      { match: '-p 5353', result: { ok: true, stdout: 'soa', stderr: '' } },
      { match: 'dig @', result: { ok: false, stdout: '', stderr: 'timeout' } },
    ]);

    await expect(
      knotHealthCheck({
        run,
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
      }),
    ).rejects.toThrow(/Unbound at 10\.0\.10\.5:53 is not responding/);
  });

  test('logs success when both resolvers respond', async () => {
    const { run } = createMockRunner([
      { match: '-p 5353', result: { ok: true, stdout: 'soa', stderr: '' } },
      { match: 'dig @', result: { ok: true, stdout: 'soa', stderr: '' } },
    ]);
    const logger = createSilentLogger();

    await knotHealthCheck({ run, config: baseConfig, systems: baseSystems, logger });

    expect(
      logger.messages.some(
        (m) => m.level === 'success' && m.message.includes('DNS server healthy'),
      ),
    ).toBe(true);
  });
});
