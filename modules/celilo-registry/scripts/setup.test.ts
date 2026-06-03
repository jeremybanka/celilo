import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type {
  DeployedSystem,
  PublicWebCapability,
  RegisterReverseProxyRequest,
} from '@celilo/capabilities';
import { registrySetup } from './setup';
import type { CeliloRegistryConfig } from '../celilo/types';

const baseConfig = {
  hostname: 'registry',
  domain: 'celilo.computer',
  path_prefix: '/registry',
} as unknown as CeliloRegistryConfig;

const baseSystems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'registry',
    ipv4_address: '10.0.20.5',
    zone: 'app',
    infrastructure: { type: 'container_service' },
  },
];

function makePublicWeb(): PublicWebCapability & {
  reverseProxyCalls: Array<Record<string, unknown>>;
} {
  const reverseProxyCalls: Array<Record<string, unknown>> = [];
  return {
    reverseProxyCalls,
    defaultHostname: 'celilo.computer',
    async publishStaticSite() {
      throw new Error('not used in this test');
    },
    async registerReverseProxy(req: RegisterReverseProxyRequest) {
      reverseProxyCalls.push({ ...req });
      return { success: true, path: req.path };
    },
    async register_route() {
      return { success: true };
    },
    async upload_static_assets() {
      return { success: true, filesUploaded: 0, contentHash: '' };
    },
    async unregister_routes() {},
    async getServerIp() {
      return '10.0.20.5';
    },
  };
}

describe('registrySetup', () => {
  test('throws when public_web is missing', async () => {
    await expect(
      registrySetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: {},
      }),
    ).rejects.toThrow(/public_web capability not available/);
  });

  test('throws when no system deployed', async () => {
    const public_web = makePublicWeb();

    await expect(
      registrySetup({
        config: baseConfig,
        systems: [],
        logger: createSilentLogger(),
        capabilities: { public_web },
      }),
    ).rejects.toThrow('No deployed system found');
  });

  test('registers reverse proxy on port 3000 using the deployed system ipv4_address', async () => {
    const public_web = makePublicWeb();

    await registrySetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { public_web },
    });

    expect(public_web.reverseProxyCalls).toEqual([
      {
        path: '/registry',
        targetHost: '10.0.20.5',
        targetPort: 3000,
        hostname: 'celilo.computer',
      },
    ]);
  });

  test('falls back to default domain when config.domain is empty', async () => {
    const public_web = makePublicWeb();
    const config = {
      ...baseConfig,
      domain: '',
    } as unknown as CeliloRegistryConfig;

    await registrySetup({
      config,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { public_web },
    });

    expect(public_web.reverseProxyCalls[0].hostname).toBe('celilo.computer');
  });
});
