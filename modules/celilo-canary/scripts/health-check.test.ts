import { describe, expect, test } from 'bun:test';
import type { DeployedSystem } from '@celilo/capabilities';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import type { CeliloCanaryConfig } from '../celilo/types';
import { checkCanary } from './health-check';

const systems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'celilo-canary',
    ipv4_address: '10.77.30.42',
    zone: 'dmz',
    infrastructure: { type: 'container_service' },
  },
];

describe('checkCanary', () => {
  test('is unhealthy without a deployed system', async () => {
    const { run } = createMockRunner([]);
    const result = await checkCanary({
      run,
      config: {} as CeliloCanaryConfig,
      systems: [],
      logger: createSilentLogger(),
    });
    expect(result.status).toBe('unhealthy');
  });

  test('is healthy when nginx and its endpoint respond', async () => {
    const { run } = createMockRunner([
      { match: 'systemctl is-active nginx.service', result: { ok: true, stdout: 'active', stderr: '' } },
      { match: 'curl', result: { ok: true, stdout: '200', stderr: '' } },
    ]);
    const result = await checkCanary({
      run,
      config: { listen_port: 8080 } as CeliloCanaryConfig,
      systems,
      logger: createSilentLogger(),
    });
    expect(result.status).toBe('healthy');
    expect(result.checks.map((check) => check.status)).toEqual(['pass', 'pass']);
  });
});
