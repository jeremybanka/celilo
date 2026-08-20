import { describe, expect, test } from 'bun:test';
import type {
  DeployedSystem,
  PrivateWebCapability,
  RegisterReverseProxyRequest,
} from '@celilo/capabilities';
import { createSilentLogger } from '@celilo/capabilities';
import type { CeliloCanaryConfig } from '../celilo/types';
import { setupCanary } from './setup';

const systems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'celilo-canary',
    ipv4_address: '10.77.30.42',
    zone: 'dmz',
    infrastructure: { type: 'container_service' },
  },
];

function privateWebHarness() {
  const calls: RegisterReverseProxyRequest[] = [];
  const capability: PrivateWebCapability = {
    defaultHostname: 'apps.home.arpa',
    async registerReverseProxy(request) {
      calls.push(request);
      return { success: true, path: request.path };
    },
    async publishStaticSite() {
      throw new Error('not used');
    },
    async getCaCertificate() {
      return '-----BEGIN CERTIFICATE-----\ncanary\n-----END CERTIFICATE-----';
    },
  };
  return { capability, calls };
}

describe('setupCanary', () => {
  test('registers the deployed DMZ container with private_web', async () => {
    const { capability, calls } = privateWebHarness();
    await setupCanary({
      config: { route_path: '/canary', listen_port: 8080 } as CeliloCanaryConfig,
      systems,
      logger: createSilentLogger(),
      privateWeb: capability,
    });

    expect(calls).toEqual([
      { path: '/canary', targetHost: '10.77.30.42', targetPort: 8080 },
    ]);
  });

  test('refuses to register a route before infrastructure exists', async () => {
    const { capability } = privateWebHarness();
    await expect(
      setupCanary({
        config: {} as CeliloCanaryConfig,
        systems: [],
        logger: createSilentLogger(),
        privateWeb: capability,
      }),
    ).rejects.toThrow('No deployed system found');
  });
});
