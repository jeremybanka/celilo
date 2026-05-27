import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeIntegrity, TarballStore } from './storage';

let dataDir: string;
let store: TarballStore;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'npm-cache-test-'));
  store = new TarballStore(dataDir);
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe('TarballStore', () => {
  test('has() is false for missing tarballs', async () => {
    expect(await store.has('@celilo/cli', '0.5.0')).toBe(false);
  });

  test('store + has + read round-trip', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    await store.store({
      name: '@celilo/cli',
      version: '0.5.0',
      bytes,
      upstreamUrl: 'https://registry.npmjs.org/@celilo/cli/-/cli-0.5.0.tgz',
    });

    expect(await store.has('@celilo/cli', '0.5.0')).toBe(true);
    const readBack = await store.read('@celilo/cli', '0.5.0');
    expect(readBack).toEqual(bytes);
  });

  test('unscoped packages store under _/', async () => {
    await store.store({
      name: 'lodash',
      version: '4.17.21',
      bytes: new Uint8Array([7, 7, 7]),
      upstreamUrl: 'https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz',
    });
    expect(await store.has('lodash', '4.17.21')).toBe(true);
    // Verify the on-disk layout matches the spec.
    const expectedPath = join(dataDir, '_', 'lodash', '4.17.21.tgz');
    const onDisk = await readFile(expectedPath);
    expect(new Uint8Array(onDisk)).toEqual(new Uint8Array([7, 7, 7]));
  });

  test('integrity verification passes on a match', async () => {
    const bytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    const expected = computeIntegrity(bytes);
    const cached = await store.store({
      name: '@test/pkg',
      version: '1.0.0',
      bytes,
      upstreamUrl: 'https://example/x.tgz',
      expectedIntegrity: expected,
    });
    expect(cached.integrity).toBe(expected);
  });

  test('integrity mismatch throws and does NOT promote tmp file', async () => {
    const bytes = new Uint8Array([0x00]);
    // Pretend upstream said the integrity is something else.
    const wrong = 'sha512-wrongwrongwrongwrongwrongwrongwrongwrong==';
    await expect(
      store.store({
        name: '@test/pkg',
        version: '2.0.0',
        bytes,
        upstreamUrl: 'https://example/x.tgz',
        expectedIntegrity: wrong,
      }),
    ).rejects.toThrow(/integrity mismatch/);

    // The cache must NOT have the tarball — atomic write means
    // the .tmp file was abandoned before rename.
    expect(await store.has('@test/pkg', '2.0.0')).toBe(false);
  });

  test('metadata.json records provenance per version', async () => {
    await store.store({
      name: '@celilo/cli',
      version: '0.5.0',
      bytes: new Uint8Array([1]),
      upstreamUrl: 'https://registry.npmjs.org/@celilo/cli/-/cli-0.5.0.tgz',
    });
    await store.store({
      name: '@celilo/cli',
      version: '0.5.1',
      bytes: new Uint8Array([2]),
      upstreamUrl: 'https://registry.npmjs.org/@celilo/cli/-/cli-0.5.1.tgz',
    });

    const meta = await store.readMetadata('@celilo/cli');
    expect(meta.name).toBe('@celilo/cli');
    expect(Object.keys(meta.versions).sort()).toEqual(['0.5.0', '0.5.1']);
    expect(meta.versions['0.5.0'].upstream_url).toContain('0.5.0.tgz');
    expect(meta.versions['0.5.0'].size).toBe(1);
    expect(meta.versions['0.5.0'].integrity).toMatch(/^sha512-/);
    expect(meta.versions['0.5.0'].fetched_at).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
    );
  });

  test('readMetadata for an uncached package returns empty', async () => {
    const meta = await store.readMetadata('@unknown/pkg');
    expect(meta).toEqual({ name: '@unknown/pkg', versions: {} });
  });
});

describe('computeIntegrity', () => {
  test('produces npm-format sha512 string', () => {
    const integrity = computeIntegrity(new Uint8Array([1, 2, 3]));
    expect(integrity).toMatch(/^sha512-[A-Za-z0-9+/=]+$/);
  });

  test('different bytes produce different integrity', () => {
    expect(computeIntegrity(new Uint8Array([1]))).not.toBe(
      computeIntegrity(new Uint8Array([2])),
    );
  });

  test('same bytes produce same integrity (deterministic)', () => {
    const bytes = new Uint8Array([0xca, 0xfe, 0xba, 0xbe]);
    expect(computeIntegrity(bytes)).toBe(computeIntegrity(bytes));
  });
});
