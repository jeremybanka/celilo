import { describe, expect, test } from 'bun:test';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import type { IptablesConfig } from '../celilo/types';
import { iptablesValidateConfig, parseZones } from './validate-config';

const baseConfig = {
  firewall_ip: '192.168.0.254',
  nat_ip: '192.168.0.253',
  zones: ['internal', 'dmz'],
  nat_rules: [],
} as unknown as IptablesConfig;

describe('parseZones', () => {
  test('passes arrays through', () => {
    expect(parseZones(['internal', 'dmz'])).toEqual(['internal', 'dmz']);
  });

  test('splits comma-separated strings and trims', () => {
    expect(parseZones(' internal,  dmz ')).toEqual(['internal', 'dmz']);
  });

  test('filters empty entries', () => {
    expect(parseZones('internal,,dmz')).toEqual(['internal', 'dmz']);
  });

  test('returns empty for null/undefined', () => {
    expect(parseZones(null)).toEqual([]);
    expect(parseZones(undefined)).toEqual([]);
  });
});

describe('iptablesValidateConfig', () => {
  test('rejects malformed upstream access before contacting the firewall', async () => {
    const { run } = createMockRunner([]);
    const config = {
      ...baseConfig,
      upstream_access_rules: [
        { source: '10.77.20.32/32', destination: '192.168.0.1/32', protocol: 'TCP', port: 0 },
      ],
    } as unknown as IptablesConfig;

    await expect(
      iptablesValidateConfig({ run, config, logger: createSilentLogger() }),
    ).rejects.toThrow(/port must be an integer from 1 to 65535/);
  });

  test('throws when zones are empty', async () => {
    const { run } = createMockRunner([]);
    const config = { ...baseConfig, zones: [] } as unknown as IptablesConfig;

    await expect(
      iptablesValidateConfig({ run, config, logger: createSilentLogger() }),
    ).rejects.toThrow('No zones configured.');
  });

  test('throws with stderr when SSH fails', async () => {
    const { run } = createMockRunner([
      { match: 'ssh ', result: { ok: false, stdout: '', stderr: 'connection refused' } },
    ]);

    await expect(
      iptablesValidateConfig({ run, config: baseConfig, logger: createSilentLogger() }),
    ).rejects.toThrow(/Cannot SSH to firewall at 192\.168\.0\.254.*connection refused/);
  });

  test('logs hostname and iptables version on success', async () => {
    const { run } = createMockRunner([
      { match: 'ssh ', result: { ok: true, stdout: 'router01\niptables v1.8.9', stderr: '' } },
    ]);
    const logger = createSilentLogger();

    await iptablesValidateConfig({ run, config: baseConfig, logger });

    expect(logger.messages.some((m) => m.message.includes('Connected to: router01'))).toBe(true);
    expect(logger.messages.some((m) => m.message.includes('iptables: iptables v1.8.9'))).toBe(true);
  });
});
