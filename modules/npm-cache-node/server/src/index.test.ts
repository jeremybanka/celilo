/**
 * Integration tests for the server. Spin up a real Bun.serve()
 * instance bound to an ephemeral port (port: 0), then exercise the
 * routes via fetch. Upstream is mocked.
 *
 * Covers the foundational-stage assertions from
 * v2/NPM_CACHE_NODE.md "Testing Strategy" — pass-through, cache
 * hit, upstream-down resilience — without needing to spin up a
 * real cele2e network.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from './index';
import {
  type UpstreamClient,
  UpstreamNotFoundError,
  UpstreamUnavailableError,
} from './upstream';

class MockUpstream implements UpstreamClient {
  packumentFetches: string[] = [];
  tarballFetches: string[] = [];
  packuments: Map<string, unknown> = new Map();
  tarballs: Map<string, Uint8Array> = new Map();
  failNextPackument = false;
  failNextTarball = false;

  async fetchPackument(name: string): Promise<unknown> {
    this.packumentFetches.push(name);
    if (this.failNextPackument) {
      this.failNextPackument = false;
      throw new UpstreamUnavailableError(`mock upstream down for ${name}`);
    }
    const p = this.packuments.get(name);
    if (!p) throw new UpstreamNotFoundError(`mock: ${name} not found`);
    return p;
  }

  async fetchTarball(tarballUrl: string): Promise<Uint8Array> {
    this.tarballFetches.push(tarballUrl);
    if (this.failNextTarball) {
      this.failNextTarball = false;
      throw new UpstreamUnavailableError(`mock upstream down for ${tarballUrl}`);
    }
    const t = this.tarballs.get(tarballUrl);
    if (!t) throw new UpstreamNotFoundError(`mock: ${tarballUrl} not found`);
    return t;
  }
}

let dataDir: string;
let upstream: MockUpstream;
let server: ReturnType<typeof Bun.serve> | null = null;
let baseUrl: string;

const PUBLISH_TOKEN = 'test-publish-token';

const TARBALL_BYTES = new Uint8Array([
  0x1f, 0x8b, 0x08, 0x00, // gzip magic + flags (just so it "looks" like a tarball)
  ...Array.from({ length: 64 }, (_, i) => i),
]);
// Compute integrity once for the test sample.
const TARBALL_INTEGRITY = (() => {
  const hash = new Bun.CryptoHasher('sha512');
  hash.update(TARBALL_BYTES);
  return `sha512-${hash.digest('base64')}`;
})();

const SAMPLE_PACKUMENT = {
  name: '@celilo/cli',
  'dist-tags': { latest: '0.5.0' },
  versions: {
    '0.5.0': {
      name: '@celilo/cli',
      version: '0.5.0',
      dist: {
        tarball: 'https://upstream.example/@celilo/cli/-/cli-0.5.0.tgz',
        integrity: TARBALL_INTEGRITY,
      },
    },
  },
};

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'npm-cache-srv-'));
  upstream = new MockUpstream();
  upstream.packuments.set('@celilo/cli', SAMPLE_PACKUMENT);
  upstream.tarballs.set(
    'https://upstream.example/@celilo/cli/-/cli-0.5.0.tgz',
    TARBALL_BYTES,
  );

  server = startServer({
    dataDir,
    port: 0, // ephemeral
    upstreamUrl: 'https://upstream.example',
    selfBaseUrl: 'http://localhost:_self_',
    upstream,
    publishTokens: PUBLISH_TOKEN, // gate PUT on a known token
    log: () => {}, // quiet during tests
  });
  baseUrl = `http://localhost:${server.port}`;
});

afterEach(async () => {
  server?.stop(true);
  await rm(dataDir, { recursive: true, force: true });
});

describe('server: health endpoints', () => {
  test('GET /-/ping returns 200 pong', async () => {
    const res = await fetch(`${baseUrl}/-/ping`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('pong');
  });

  test('GET / returns 200 banner', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('npm-cache-node');
  });

  test('unrecognized path returns 404', async () => {
    const res = await fetch(`${baseUrl}/garbage/here/extra/segments`);
    expect(res.status).toBe(404);
  });
});

describe('server: packument fetch', () => {
  test('GET /@scope/name returns the rewritten packument', async () => {
    const res = await fetch(`${baseUrl}/@celilo/cli`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as typeof SAMPLE_PACKUMENT;
    expect(body.versions['0.5.0'].dist.tarball).toBe(
      'http://localhost:_self_/@celilo/cli/-/cli-0.5.0.tgz',
    );
    // Integrity passes through unchanged.
    expect(body.versions['0.5.0'].dist.integrity).toBe(TARBALL_INTEGRITY);
    expect(upstream.packumentFetches).toEqual(['@celilo/cli']);
  });

  test('upstream 404 for unknown package → 404', async () => {
    const res = await fetch(`${baseUrl}/@unknown/pkg`);
    expect(res.status).toBe(404);
  });

  test('upstream failure → 502', async () => {
    upstream.failNextPackument = true;
    const res = await fetch(`${baseUrl}/@celilo/cli`);
    expect(res.status).toBe(502);
  });
});

describe('server: tarball fetch + cache', () => {
  test('first tarball fetch is a MISS that populates the cache', async () => {
    const res = await fetch(`${baseUrl}/@celilo/cli/-/cli-0.5.0.tgz`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes).toEqual(TARBALL_BYTES);
    // One packument fetch (to find the upstream URL) + one tarball fetch.
    expect(upstream.packumentFetches).toEqual(['@celilo/cli']);
    expect(upstream.tarballFetches).toEqual([
      'https://upstream.example/@celilo/cli/-/cli-0.5.0.tgz',
    ]);
  });

  test('second tarball fetch is a HIT — zero upstream calls', async () => {
    // Prime the cache.
    await fetch(`${baseUrl}/@celilo/cli/-/cli-0.5.0.tgz`);
    upstream.packumentFetches = [];
    upstream.tarballFetches = [];

    // Now fetch again.
    const res = await fetch(`${baseUrl}/@celilo/cli/-/cli-0.5.0.tgz`);
    expect(res.status).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes).toEqual(TARBALL_BYTES);
    // No upstream traffic on a HIT.
    expect(upstream.packumentFetches).toEqual([]);
    expect(upstream.tarballFetches).toEqual([]);
  });

  test('upstream-down resilience: cached tarball still serves', async () => {
    // Prime the cache.
    await fetch(`${baseUrl}/@celilo/cli/-/cli-0.5.0.tgz`);
    // Simulate upstream becoming unreachable.
    upstream.failNextPackument = true;
    upstream.failNextTarball = true;

    const res = await fetch(`${baseUrl}/@celilo/cli/-/cli-0.5.0.tgz`);
    expect(res.status).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes).toEqual(TARBALL_BYTES);
  });

  test('upstream-down for an UNCACHED tarball: 502 (not silently 404)', async () => {
    // Different version — not cached, upstream packument lookup will
    // succeed but the tarball URL won't be in the packument because
    // we only seeded version 0.5.0. So this 404s at the
    // version-lookup step instead of 502'ing on upstream-down. We
    // need a separate case: ask for the version that IS in the
    // packument but make the tarball fetch fail.
    upstream.failNextTarball = true;
    const res = await fetch(`${baseUrl}/@celilo/cli/-/cli-0.5.0.tgz`);
    expect(res.status).toBe(502);
  });

  test('integrity mismatch on a cached fetch returns 502', async () => {
    // Plant a packument that LIES about integrity.
    upstream.packuments.set('@celilo/cli', {
      ...SAMPLE_PACKUMENT,
      versions: {
        '0.5.0': {
          ...SAMPLE_PACKUMENT.versions['0.5.0'],
          dist: {
            ...SAMPLE_PACKUMENT.versions['0.5.0'].dist,
            integrity: 'sha512-WRONG/HASH==',
          },
        },
      },
    });

    const res = await fetch(`${baseUrl}/@celilo/cli/-/cli-0.5.0.tgz`);
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('integrity_mismatch');
  });

  test('malformed tarball filename returns 400', async () => {
    const res = await fetch(`${baseUrl}/@celilo/cli/-/wrongbasename-1.0.0.tgz`);
    expect(res.status).toBe(400);
  });
});

describe('server: publish (PUT) → local-origin storage', () => {
  const PUBLISH_TARBALL = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 42, 43, 44]);
  const publishBody = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({
      _id: '@celilo/cli',
      name: '@celilo/cli',
      'dist-tags': { latest: '9.9.9' },
      versions: {
        '9.9.9': { name: '@celilo/cli', version: '9.9.9', dist: {} },
      },
      _attachments: {
        'cli-9.9.9.tgz': {
          content_type: 'application/octet-stream',
          data: Buffer.from(PUBLISH_TARBALL).toString('base64'),
          length: PUBLISH_TARBALL.byteLength,
        },
      },
      ...overrides,
    });

  const authHeaders = {
    'content-type': 'application/json',
    authorization: `Bearer ${PUBLISH_TOKEN}`,
  };

  test('PUT lands the tarball in local storage, servable without upstream', async () => {
    const put = await fetch(`${baseUrl}/@celilo%2Fcli`, {
      method: 'PUT',
      headers: authHeaders,
      body: publishBody(),
    });
    expect(put.status).toBe(201);
    expect(((await put.json()) as { ok: boolean }).ok).toBe(true);

    // The published version now serves from local storage — no upstream call.
    upstream.packumentFetches = [];
    upstream.tarballFetches = [];
    const get = await fetch(`${baseUrl}/@celilo/cli/-/cli-9.9.9.tgz`);
    expect(get.status).toBe(200);
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(PUBLISH_TARBALL);
    expect(upstream.tarballFetches).toEqual([]);
  });

  test('PUT with a valid token succeeds (201)', async () => {
    const res = await fetch(`${baseUrl}/@celilo%2Fcli`, {
      method: 'PUT',
      headers: authHeaders,
      body: publishBody(),
    });
    expect(res.status).toBe(201);
  });

  test('PUT with a bad token → 401', async () => {
    const res = await fetch(`${baseUrl}/@celilo%2Fcli`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: 'Bearer wrong' },
      body: publishBody(),
    });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: string }).error).toBe('unauthorized');
  });

  test('PUT with no Authorization header → 401', async () => {
    const res = await fetch(`${baseUrl}/@celilo%2Fcli`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: publishBody(),
    });
    expect(res.status).toBe(401);
  });

  test('malformed publish body → 400', async () => {
    const res = await fetch(`${baseUrl}/@celilo%2Fcli`, {
      method: 'PUT',
      headers: authHeaders,
      body: '{ not json',
    });
    expect(res.status).toBe(400);
  });

  test('publish with a mismatched declared integrity → 400', async () => {
    const res = await fetch(`${baseUrl}/@celilo%2Fcli`, {
      method: 'PUT',
      headers: authHeaders,
      body: publishBody({
        versions: {
          '9.9.9': { name: '@celilo/cli', version: '9.9.9', dist: { integrity: 'sha512-WRONG==' } },
        },
      }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('integrity_mismatch');
  });
});
