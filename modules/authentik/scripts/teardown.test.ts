import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type { PublicWebCapability } from '@celilo/capabilities';
import { authentikTeardown } from './teardown';

function makePublicWeb(opts: { throwMessage?: string } = {}): PublicWebCapability & {
  unregisterCount: number;
} {
  const state = { unregisterCount: 0, defaultHostname: 'www.iamtheinternet.org' };
  const mock = Object.assign(state, {
    async publishStaticSite() {
      return { success: true, path: '/', filesUploaded: 0, contentHash: '' };
    },
    async registerReverseProxy() {
      return { success: true, path: '/' };
    },
    async register_route() {
      return { success: true };
    },
    async upload_static_assets() {
      return { success: true, filesUploaded: 0, contentHash: '' };
    },
    async unregister_routes() {
      state.unregisterCount += 1;
      if (opts.throwMessage) throw new Error(opts.throwMessage);
    },
    async getServerIp() {
      return '10.0.0.1';
    },
  });
  return mock;
}

describe('authentikTeardown', () => {
  test('no-op when public_web missing', async () => {
    const logger = createSilentLogger();
    await authentikTeardown({ logger, capabilities: {} });
    expect(logger.messages).toEqual([]);
  });

  test('calls unregister_routes exactly once', async () => {
    const public_web = makePublicWeb();
    await authentikTeardown({
      logger: createSilentLogger(),
      capabilities: { public_web },
    });
    expect(public_web.unregisterCount).toBe(1);
  });

  test('unregister_routes failure is swallowed as a warning', async () => {
    const public_web = makePublicWeb({ throwMessage: 'already gone' });
    const logger = createSilentLogger();

    await authentikTeardown({ logger, capabilities: { public_web } });

    expect(
      logger.messages.some(
        (m) => m.level === 'warn' && m.message.includes('already gone'),
      ),
    ).toBe(true);
  });
});
