/**
 * Unit coverage for the npm-consumer fetch helpers in cli/build.ts (ce-i2i).
 * These back `stageFromPublic()` — the path that populates the simulator
 * caches by fetching from the public celilo sources when there's no monorepo.
 * `fetch` is stubbed so the branches (latest-resolution, required vs optional)
 * are exercised without hitting the network.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fetchAptPool, fetchPublishedTarball, fetchSiteFile } from '../src/cli/build';

const realFetch = globalThis.fetch;
let tmp: string;

function stubFetch(handler: (url: string) => Response | Promise<Response>): void {
  // @ts-expect-error — narrowing the full fetch signature to (url) is fine here
  globalThis.fetch = (input: string | URL) => handler(String(input));
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'stage-public-'));
});

afterEach(() => {
  globalThis.fetch = realFetch;
  rmSync(tmp, { recursive: true, force: true });
});

describe('fetchPublishedTarball', () => {
  test('resolves dist-tags.latest → tarball and writes it under the registry filename', async () => {
    const tgz = new Uint8Array([1, 2, 3, 4]);
    stubFetch((url) => {
      if (url === 'https://reg.test/@celilo/cli') {
        return Response.json({
          'dist-tags': { latest: '1.2.3' },
          versions: {
            '1.2.3': { dist: { tarball: 'https://reg.test/@celilo/cli/-/cli-1.2.3.tgz' } },
          },
        });
      }
      if (url === 'https://reg.test/@celilo/cli/-/cli-1.2.3.tgz') {
        return new Response(tgz);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    await fetchPublishedTarball('@celilo/cli', tmp, 'https://reg.test');

    const out = join(tmp, 'cli-1.2.3.tgz');
    expect(existsSync(out)).toBe(true);
    expect(new Uint8Array(readFileSync(out))).toEqual(tgz);
  });

  test('throws when the registry has no dist-tags.latest', async () => {
    stubFetch(() => Response.json({ versions: {} }));
    await expect(fetchPublishedTarball('@celilo/cli', tmp, 'https://reg.test')).rejects.toThrow(
      /no dist-tags.latest/,
    );
  });

  test('throws on a non-OK packument response', async () => {
    stubFetch(() => new Response('nope', { status: 404 }));
    await expect(fetchPublishedTarball('@celilo/nope', tmp, 'https://reg.test')).rejects.toThrow(
      /HTTP 404/,
    );
  });
});

describe('fetchSiteFile', () => {
  test('writes the file when present', async () => {
    stubFetch(() => new Response('#!/bin/sh\n'));
    await fetchSiteFile('https://site.test', 'install.sh', tmp, { required: true });
    expect(readFileSync(join(tmp, 'install.sh'), 'utf-8')).toBe('#!/bin/sh\n');
  });

  test('required missing file throws', async () => {
    stubFetch(() => new Response('', { status: 404 }));
    await expect(
      fetchSiteFile('https://site.test', 'install.sh', tmp, { required: true }),
    ).rejects.toThrow(/HTTP 404/);
  });

  test('optional missing file is skipped silently', async () => {
    stubFetch(() => new Response('', { status: 404 }));
    await fetchSiteFile('https://site.test', 'bootstrap.sh', tmp, { required: false });
    expect(existsSync(join(tmp, 'bootstrap.sh'))).toBe(false);
  });
});

describe('fetchAptPool', () => {
  // A Packages stanza only needs its Filename: line for our parser.
  const packagesFor = (deb: string): string =>
    `Package: celilo\nVersion: 1.2.3\nFilename: ${deb}\n\n`;

  test('downloads each Filename: deb (deduped across arches) into the pool', async () => {
    const amd64 = 'pool/main/c/celilo/celilo_1.2.3_amd64.deb';
    const arm64 = 'pool/main/c/celilo/celilo_1.2.3_arm64.deb';
    const boot = 'pool/main/c/celilo-bootstrap/celilo-bootstrap_1.2.3_all.deb';
    stubFetch((url) => {
      if (url.endsWith('/binary-amd64/Packages'))
        return new Response(packagesFor(amd64) + packagesFor(boot));
      if (url.endsWith('/binary-arm64/Packages'))
        return new Response(packagesFor(arm64) + packagesFor(boot));
      if (url.endsWith('.deb')) return new Response(new Uint8Array([0xde, 0xb0]));
      throw new Error(`unexpected fetch: ${url}`);
    });

    const count = await fetchAptPool('https://apt.test', tmp);

    // amd64 + arm64 + one bootstrap (the arch-all deb is fetched once, not twice).
    expect(count).toBe(3);
    expect(existsSync(join(tmp, 'celilo_1.2.3_amd64.deb'))).toBe(true);
    expect(existsSync(join(tmp, 'celilo_1.2.3_arm64.deb'))).toBe(true);
    expect(existsSync(join(tmp, 'celilo-bootstrap_1.2.3_all.deb'))).toBe(true);
  });

  test('falls back to Packages.gz when uncompressed Packages is absent', async () => {
    const boot = 'pool/main/c/celilo-bootstrap/celilo-bootstrap_1.2.3_all.deb';
    stubFetch((url) => {
      if (url.endsWith('/Packages')) return new Response('', { status: 404 });
      if (url.endsWith('/Packages.gz'))
        return new Response(gzipSync(Buffer.from(packagesFor(boot))));
      if (url.endsWith('.deb')) return new Response(new Uint8Array([1]));
      throw new Error(`unexpected fetch: ${url}`);
    });

    // Same deb advertised in both arch indexes → deduped to one download.
    const count = await fetchAptPool('https://apt.test', tmp);
    expect(count).toBe(1);
    expect(existsSync(join(tmp, 'celilo-bootstrap_1.2.3_all.deb'))).toBe(true);
  });

  test('throws when the repo advertises no debs', async () => {
    stubFetch(() => new Response('', { status: 404 }));
    await expect(fetchAptPool('https://apt.test', tmp)).rejects.toThrow(/HTTP 404/);
  });
});
