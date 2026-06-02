import { describe, expect, test } from 'bun:test';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import { knotHealthCheck } from './health-check';
import type { KnotUnboundInternalConfig } from '../celilo/types';

const baseConfig = {
  domain: 'example.org',
  target_ip: '10.0.10.5',
} as unknown as KnotUnboundInternalConfig;

describe('knotHealthCheck', () => {
  test('throws when target_ip is missing', async () => {
    const { run } = createMockRunner([]);
    const config = { ...baseConfig, target_ip: '' } as unknown as KnotUnboundInternalConfig;

    await expect(
      knotHealthCheck({ run, config, logger: createSilentLogger() }),
    ).rejects.toThrow('No target_ip configured');
  });

  test('strips CIDR suffix from target_ip', async () => {
    const { run, calls } = createMockRunner([
      { match: '-p 5353', result: { ok: true, stdout: 'soa', stderr: '' } },
      { match: 'dig @', result: { ok: true, stdout: 'soa', stderr: '' } },
    ]);
    const config = { ...baseConfig, target_ip: '10.0.10.5/24' } as unknown as KnotUnboundInternalConfig;

    await knotHealthCheck({ run, config, logger: createSilentLogger() });

    expect(calls[0].cmd).toContain('@10.0.10.5 ');
    expect(calls[0].cmd).not.toContain('/24');
  });

  test('queries Knot on :5353 then Unbound on :53', async () => {
    const { run, calls } = createMockRunner([
      { match: '-p 5353', result: { ok: true, stdout: 'soa', stderr: '' } },
      { match: /^dig @10\.0\.10\.5 example\.org\. SOA/, result: { ok: true, stdout: 'soa', stderr: '' } },
    ]);

    await knotHealthCheck({ run, config: baseConfig, logger: createSilentLogger() });

    expect(calls).toHaveLength(2);
    expect(calls[0].cmd).toContain('-p 5353');
    expect(calls[1].cmd).not.toContain('-p 5353');
  });

  test('throws when Knot does not respond', async () => {
    const { run } = createMockRunner([
      { match: '-p 5353', result: { ok: false, stdout: '', stderr: 'timeout' } },
    ]);

    await expect(
      knotHealthCheck({ run, config: baseConfig, logger: createSilentLogger() }),
    ).rejects.toThrow(/Knot DNS at 10\.0\.10\.5:5353 is not responding/);
  });

  test('throws when Unbound does not respond', async () => {
    const { run } = createMockRunner([
      { match: '-p 5353', result: { ok: true, stdout: 'soa', stderr: '' } },
      { match: 'dig @', result: { ok: false, stdout: '', stderr: 'timeout' } },
    ]);

    await expect(
      knotHealthCheck({ run, config: baseConfig, logger: createSilentLogger() }),
    ).rejects.toThrow(/Unbound at 10\.0\.10\.5:53 is not responding/);
  });

  test('logs success when both resolvers respond', async () => {
    const { run } = createMockRunner([
      { match: '-p 5353', result: { ok: true, stdout: 'soa', stderr: '' } },
      { match: 'dig @', result: { ok: true, stdout: 'soa', stderr: '' } },
    ]);
    const logger = createSilentLogger();

    await knotHealthCheck({ run, config: baseConfig, logger });

    expect(logger.messages.some((m) => m.level === 'success' && m.message.includes('DNS server healthy'))).toBe(
      true,
    );
  });
});
