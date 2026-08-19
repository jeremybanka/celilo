import { describe, expect, test } from 'bun:test';
import type { DeployedSystem } from '@celilo/capabilities';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import type { KnotUnboundSecondaryConfig } from '../celilo/types';
import { secondaryHealthCheck } from './health-check';

const config = { domain: 'infra.home.arpa' } as KnotUnboundSecondaryConfig;
const systems = [{ ipv4_address: '10.77.20.11' }] as DeployedSystem[];

describe('secondaryHealthCheck', () => {
  test('requires a non-empty SOA from Knot and Unbound', async () => {
    const { run, calls } = createMockRunner([
      { match: '-p 5353', result: { ok: true, stdout: 'soa', stderr: '' } },
      { match: 'dig @', result: { ok: true, stdout: 'soa', stderr: '' } },
    ]);

    await secondaryHealthCheck({ run, config, systems, logger: createSilentLogger() });

    expect(calls).toHaveLength(2);
    expect(calls[0].cmd).toContain('@10.77.20.11 -p 5353 infra.home.arpa. SOA');
    expect(calls[1].cmd).toContain('@10.77.20.11 infra.home.arpa. SOA');
  });

  test('rejects an empty response even when dig exits zero', async () => {
    const { run } = createMockRunner([
      { match: '-p 5353', result: { ok: true, stdout: '', stderr: '' } },
    ]);

    await expect(
      secondaryHealthCheck({ run, config, systems, logger: createSilentLogger() }),
    ).rejects.toThrow('did not return the replicated SOA');
  });
});
