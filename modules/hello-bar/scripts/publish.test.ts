import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type { PublicWebCapability, PublishStaticSiteRequest } from '@celilo/capabilities';
import type { HelloBarConfig } from '../celilo/types';
import { helloPublish } from './publish';

function makePublicWeb(
  result = { success: true, path: '/bar', filesUploaded: 1, contentHash: 'abc' },
): PublicWebCapability & { calls: PublishStaticSiteRequest[] } {
  const calls: PublishStaticSiteRequest[] = [];
  return {
    calls,
    defaultHostname: 'celilo.computer',
    async publishStaticSite(req: PublishStaticSiteRequest) {
      calls.push(req);
      return result;
    },
    async registerReverseProxy() {
      return { success: true, path: '/bar' };
    },
    async register_route() {
      return { success: true };
    },
    async upload_static_assets() {
      return { success: true, filesUploaded: 0, contentHash: '' };
    },
    async unregister_routes() {},
    async getServerIp() {
      return '10.0.10.10';
    },
  };
}

const config = (overrides: Partial<HelloBarConfig> = {}): HelloBarConfig =>
  ({ domain: 'iamtheinternet.org', path: '/bar', ...overrides }) as HelloBarConfig;

describe('helloPublish', () => {
  test('throws when public_web is missing', async () => {
    await expect(
      helloPublish({ config: config(), logger: createSilentLogger(), capabilities: {} }),
    ).rejects.toThrow(/public_web capability not available/);
  });

  test('publishes at the configured domain and path', async () => {
    const public_web = makePublicWeb();

    await helloPublish({
      config: config(),
      logger: createSilentLogger(),
      capabilities: { public_web },
      sourceDir: '/tmp/fake-site',
    });

    expect(public_web.calls).toEqual([
      { path: '/bar', sourceDir: '/tmp/fake-site', hostname: 'iamtheinternet.org' },
    ]);
  });

  test('honors a non-default path and domain', async () => {
    const public_web = makePublicWeb();

    await helloPublish({
      config: config({ domain: 'example.net', path: '/other' }),
      logger: createSilentLogger(),
      capabilities: { public_web },
      sourceDir: '/tmp/fake-site',
    });

    expect(public_web.calls[0].hostname).toBe('example.net');
    expect(public_web.calls[0].path).toBe('/other');
  });

  test('throws when publishStaticSite reports failure', async () => {
    const public_web = makePublicWeb({
      success: false,
      path: '/bar',
      filesUploaded: 0,
      contentHash: '',
    });

    await expect(
      helloPublish({
        config: config(),
        logger: createSilentLogger(),
        capabilities: { public_web },
        sourceDir: '/tmp/fake-site',
      }),
    ).rejects.toThrow(/Failed to publish hello-bar/);
  });
});
