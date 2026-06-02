import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type {
  PublicWebCapability,
  RegisterReverseProxyRequest,
} from '@celilo/capabilities';
import { registrySetup } from './setup';
import type { CeliloRegistryConfig } from '../celilo/types';

const baseConfig = {
  hostname: 'registry',
  domain: 'celilo.computer',
  path_prefix: '/registry',
  target_ip: '10.0.20.5',
} as unknown as CeliloRegistryConfig;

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
        logger: createSilentLogger(),
        capabilities: {},
      }),
    ).rejects.toThrow(/public_web capability not available/);
  });

  test('throws when target_ip is missing', async () => {
    const public_web = makePublicWeb();
    const config = { ...baseConfig, target_ip: '' } as unknown as CeliloRegistryConfig;

    await expect(
      registrySetup({
        config,
        logger: createSilentLogger(),
        capabilities: { public_web },
      }),
    ).rejects.toThrow('No container IP found');
  });

  test('registers reverse proxy on port 3000 with CIDR stripped', async () => {
    const public_web = makePublicWeb();
    const config = {
      ...baseConfig,
      target_ip: '10.0.20.5/24',
    } as unknown as CeliloRegistryConfig;

    await registrySetup({
      config,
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
      logger: createSilentLogger(),
      capabilities: { public_web },
    });

    expect(public_web.reverseProxyCalls[0].hostname).toBe('celilo.computer');
  });
});
