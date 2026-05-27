import { describe, expect, test } from 'bun:test';
import { parsePath, tarballStoragePath, versionFromFilename } from './parse-path';

describe('parsePath', () => {
  test('scoped packument: /@scope/name', () => {
    expect(parsePath('/@celilo/cli')).toEqual({ name: '@celilo/cli' });
  });

  test('scoped packument with URL-encoded slash (bun form)', () => {
    expect(parsePath('/@celilo%2Fcli')).toEqual({ name: '@celilo/cli' });
  });

  test('scoped tarball: /@scope/name/-/file', () => {
    expect(parsePath('/@celilo/cli/-/cli-0.5.0.tgz')).toEqual({
      name: '@celilo/cli',
      file: 'cli-0.5.0.tgz',
    });
  });

  test('unscoped packument', () => {
    expect(parsePath('/lodash')).toEqual({ name: 'lodash' });
  });

  test('unscoped tarball', () => {
    expect(parsePath('/lodash/-/lodash-4.17.21.tgz')).toEqual({
      name: 'lodash',
      file: 'lodash-4.17.21.tgz',
    });
  });

  test('unscoped with hyphenated name', () => {
    expect(parsePath('/react-router-dom/-/react-router-dom-6.20.0.tgz')).toEqual({
      name: 'react-router-dom',
      file: 'react-router-dom-6.20.0.tgz',
    });
  });

  test('empty path → null', () => {
    expect(parsePath('/')).toBeNull();
    expect(parsePath('')).toBeNull();
  });

  test('garbage trailing segments → null', () => {
    expect(parsePath('/@scope/name/extra')).toBeNull();
    expect(parsePath('/name/garbage/extra')).toBeNull();
  });

  test('malformed URL encoding → null (no throw)', () => {
    expect(parsePath('/%xx')).toBeNull();
  });
});

describe('tarballStoragePath', () => {
  test('scoped → <scope>/<name>/<version>.tgz', () => {
    expect(tarballStoragePath('@celilo/cli', '0.5.0')).toBe('@celilo/cli/0.5.0.tgz');
  });

  test('unscoped → _/<name>/<version>.tgz', () => {
    expect(tarballStoragePath('lodash', '4.17.21')).toBe('_/lodash/4.17.21.tgz');
  });

  test('scoped with bad name (no slash) throws', () => {
    expect(() => tarballStoragePath('@no-slash', '1.0.0')).toThrow(
      /Invalid scoped name/,
    );
  });
});

describe('versionFromFilename', () => {
  // Modern convention — what `bun pm pack` and current `npm pack`
  // produce, and what npmjs.com serves at /@scope/name/-/...
  test('scoped modern: <scope>-<name>-<version>.tgz', () => {
    expect(versionFromFilename('celilo-cli-0.5.0.tgz', '@celilo/cli')).toBe('0.5.0');
  });

  test('scoped modern with hyphenated name', () => {
    expect(versionFromFilename('celilo-event-bus-0.1.4.tgz', '@celilo/event-bus')).toBe(
      '0.1.4',
    );
  });

  test('scoped modern with prerelease', () => {
    expect(versionFromFilename('celilo-cli-1.2.3-alpha.0.tgz', '@celilo/cli')).toBe(
      '1.2.3-alpha.0',
    );
  });

  // Legacy convention — older `npm pack` and some bespoke registries.
  test('scoped legacy: <name>-<version>.tgz (fallback path)', () => {
    expect(versionFromFilename('cli-0.5.0.tgz', '@celilo/cli')).toBe('0.5.0');
  });

  // Regression test for the prerelease-version bug: naive
  // lastIndexOf('-') returns the dash between `3` and `alpha`,
  // yielding `alpha.0` instead of `1.2.3-alpha.0`.
  test('scoped legacy prerelease', () => {
    expect(versionFromFilename('cli-1.2.3-alpha.0.tgz', '@celilo/cli')).toBe(
      '1.2.3-alpha.0',
    );
  });

  test('unscoped with hyphenated name + prerelease', () => {
    expect(
      versionFromFilename('react-router-dom-6.20.0-rc.1.tgz', 'react-router-dom'),
    ).toBe('6.20.0-rc.1');
  });

  test('filename without .tgz → null', () => {
    expect(versionFromFilename('cli-0.5.0.zip', '@celilo/cli')).toBeNull();
  });

  test('filename basename does not match name → null', () => {
    expect(versionFromFilename('other-0.5.0.tgz', '@celilo/cli')).toBeNull();
  });
});
