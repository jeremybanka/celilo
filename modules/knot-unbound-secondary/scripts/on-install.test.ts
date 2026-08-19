import { describe, expect, test } from 'bun:test';
import type { DeployedSystem, FirewallCapability } from '@celilo/capabilities';
import { createSilentLogger } from '@celilo/capabilities';
import type { KnotUnboundSecondaryConfig } from '../celilo/types';
import { secondaryOnInstall } from './on-install';

const config = {
  dmz_ingress_ip: '10.77.30.11',
} as KnotUnboundSecondaryConfig;
const systems = [{ ipv4_address: '10.77.20.11' }] as DeployedSystem[];

describe('secondaryOnInstall', () => {
  test('publishes client DNS and replication on the protected-zone ingress', async () => {
    const calls: unknown[] = [];
    const firewall = {
      async exposeService(request: unknown) {
        calls.push(request);
        return { externalIp: '10.77.30.11', natIp: '10.77.30.11' };
      },
    } as FirewallCapability;

    await secondaryOnInstall({
      config,
      systems,
      logger: createSilentLogger(),
      capabilities: { firewall },
    });

    expect(calls).toEqual([
      {
        internalIp: '10.77.20.11',
        ports: [53, 5353],
        protocol: 'UDP',
        description: 'internal DNS secondary and zone replication',
        ingressIp: '10.77.30.11',
      },
      {
        internalIp: '10.77.20.11',
        ports: [53, 5353],
        protocol: 'TCP',
        description: 'internal DNS secondary and zone replication',
        ingressIp: '10.77.30.11',
      },
    ]);
  });

  test('fails closed without a firewall capability', async () => {
    await expect(
      secondaryOnInstall({
        config,
        systems,
        logger: createSilentLogger(),
        capabilities: {},
      }),
    ).rejects.toThrow('No firewall capability');
  });
});
