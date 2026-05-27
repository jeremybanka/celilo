import { describe, expect, test } from 'bun:test';
import {
  expectedIntegrity,
  originalTarballUrl,
  rewritePackumentTarballUrls,
} from './upstream';

const SAMPLE_PACKUMENT = {
  name: '@celilo/cli',
  'dist-tags': { latest: '0.5.0' },
  versions: {
    '0.5.0': {
      name: '@celilo/cli',
      version: '0.5.0',
      dist: {
        tarball: 'https://registry.npmjs.org/@celilo/cli/-/cli-0.5.0.tgz',
        shasum: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        integrity: 'sha512-deadbeef==',
      },
    },
    '0.4.0': {
      name: '@celilo/cli',
      version: '0.4.0',
      dist: {
        tarball: 'https://registry.npmjs.org/@celilo/cli/-/cli-0.4.0.tgz',
        integrity: 'sha512-cafebabe==',
      },
    },
  },
};

describe('rewritePackumentTarballUrls', () => {
  test('swaps the upstream prefix for our prefix in every dist.tarball', () => {
    const input = structuredClone(SAMPLE_PACKUMENT);
    const result = rewritePackumentTarballUrls(
      input,
      'https://npm.lab.example.com',
      'https://registry.npmjs.org',
    ) as typeof SAMPLE_PACKUMENT;

    expect(result.versions['0.5.0'].dist.tarball).toBe(
      'https://npm.lab.example.com/@celilo/cli/-/cli-0.5.0.tgz',
    );
    expect(result.versions['0.4.0'].dist.tarball).toBe(
      'https://npm.lab.example.com/@celilo/cli/-/cli-0.4.0.tgz',
    );
    // Other dist fields untouched.
    expect(result.versions['0.5.0'].dist.integrity).toBe('sha512-deadbeef==');
    expect(result.versions['0.5.0'].dist.shasum).toBe(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    );
  });

  test('handles trailing slashes on both URLs', () => {
    const input = structuredClone(SAMPLE_PACKUMENT);
    const result = rewritePackumentTarballUrls(
      input,
      'https://npm.lab.example.com/',
      'https://registry.npmjs.org/',
    ) as typeof SAMPLE_PACKUMENT;
    // The result should NOT have a double-slash.
    expect(result.versions['0.5.0'].dist.tarball).toBe(
      'https://npm.lab.example.com/@celilo/cli/-/cli-0.5.0.tgz',
    );
  });

  test('non-object input passes through unchanged', () => {
    expect(rewritePackumentTarballUrls(null, 'a', 'b')).toBeNull();
    expect(rewritePackumentTarballUrls('string', 'a', 'b')).toBe('string');
  });

  test('packument without versions passes through unchanged (structurally)', () => {
    // After the clone-before-mutate fix, the result is a fresh
    // object — same content but different reference. Use toEqual
    // for structural equality.
    const input = { name: 'pkg' };
    expect(rewritePackumentTarballUrls(input, 'a', 'b')).toEqual(input);
  });

  test('does NOT mutate the input packument', () => {
    // Regression test: an earlier version of this function mutated
    // dist.tarball in place. When the same packument object was
    // reused for a tarball lookup (which calls `originalTarballUrl`
    // to get the UPSTREAM tarball URL), the lookup got the
    // already-rewritten URL and the cache server tried to fetch
    // tarballs from itself.
    const input = structuredClone(SAMPLE_PACKUMENT);
    rewritePackumentTarballUrls(input, 'https://us.example', 'https://registry.npmjs.org');
    expect(input.versions['0.5.0'].dist.tarball).toBe(
      'https://registry.npmjs.org/@celilo/cli/-/cli-0.5.0.tgz',
    );
  });
});

describe('originalTarballUrl', () => {
  test('returns the URL when version exists', () => {
    expect(originalTarballUrl(SAMPLE_PACKUMENT, '0.5.0')).toBe(
      'https://registry.npmjs.org/@celilo/cli/-/cli-0.5.0.tgz',
    );
  });

  test('returns null when version missing', () => {
    expect(originalTarballUrl(SAMPLE_PACKUMENT, '99.0.0')).toBeNull();
  });

  test('returns null for malformed packument', () => {
    expect(originalTarballUrl(null, '1.0.0')).toBeNull();
    expect(originalTarballUrl({}, '1.0.0')).toBeNull();
  });
});

describe('expectedIntegrity', () => {
  test('returns integrity when present', () => {
    expect(expectedIntegrity(SAMPLE_PACKUMENT, '0.5.0')).toBe('sha512-deadbeef==');
  });

  test('returns null when version has no integrity field', () => {
    const noIntegrity = {
      versions: {
        '1.0.0': { dist: { tarball: 'https://example/x.tgz' } },
      },
    };
    expect(expectedIntegrity(noIntegrity, '1.0.0')).toBeNull();
  });
});
