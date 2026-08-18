/**
 * The assertion that matters here is the REASON, not that it threw.
 *
 * `install_browser` defaults to false, so "no browser" is the normal state
 * of a management host. A consumer that reported it as a failing check
 * would take every browser-using module from verified to permanently
 * unverified on any host that had not opted in. A test asserting only
 * "it threw" would not catch that.
 */

import { describe, expect, test } from 'bun:test';
import {
  BROWSER_DESCRIPTOR_PATH,
  BROWSER_EXECUTABLE_PATH,
  BROWSER_ROOT,
  type BrowserFilesystem,
  BrowserUnavailableError,
  moduleArtifactDir,
  resolveBrowser,
} from './browser';

const DESCRIPTOR = JSON.stringify({
  schemaVersion: 1,
  browser: 'chromium',
  flavor: 'headless-shell',
  browserVersion: '148.0.7778.0',
  playwrightVersion: '1.60.0',
  revision: '1223',
  writtenBy: 'celilo-mgmt 0.5.0',
});

/** A filesystem built from what is present, so each case reads as a host state. */
function fakeFs(opts: {
  rootEntries?: string[];
  executable?: 'missing' | 'not-executable' | 'ok';
  descriptor?: string | null;
}): BrowserFilesystem {
  return {
    listDir: (path) => (path === BROWSER_ROOT ? (opts.rootEntries ?? []) : []),
    probeExecutable: (path) =>
      path === BROWSER_EXECUTABLE_PATH ? (opts.executable ?? 'missing') : 'missing',
    readTextFile: (path) => (path === BROWSER_DESCRIPTOR_PATH ? (opts.descriptor ?? null) : null),
  };
}

function expectUnavailable(fs: BrowserFilesystem): BrowserUnavailableError {
  try {
    resolveBrowser(fs);
  } catch (error) {
    if (error instanceof BrowserUnavailableError) return error;
    throw error;
  }
  throw new Error('resolveBrowser resolved, but the browser should have been unavailable');
}

describe('resolveBrowser', () => {
  test('resolves a present symlink and descriptor', () => {
    const browser = resolveBrowser(
      fakeFs({
        rootEntries: ['current', 'chromium_headless_shell-1223'],
        executable: 'ok',
        descriptor: DESCRIPTOR,
      }),
    );

    expect(browser).toEqual({
      browser: 'chromium',
      flavor: 'headless-shell',
      executablePath: BROWSER_EXECUTABLE_PATH,
      browserVersion: '148.0.7778.0',
      playwrightVersion: '1.60.0',
      revision: '1223',
    });
  });

  test('nothing installed → not_provisioned, naming the fix', () => {
    const error = expectUnavailable(fakeFs({ rootEntries: [] }));

    expect(error.reason).toBe('not_provisioned');
    expect(error.message).toContain('install_browser');
    expect(error.message).toContain('celilo-mgmt');
  });

  test('the tree exists but holds no build → still not_provisioned', () => {
    // The role creates `current` before it fetches anything, so an empty
    // `current` is not evidence that an install ever ran.
    const error = expectUnavailable(fakeFs({ rootEntries: ['current'] }));

    expect(error.reason).toBe('not_provisioned');
  });

  test('a build directory with no binary in it → unusable, NOT not_provisioned', () => {
    // Hit in practice: the directory satisfies every path check and then
    // fails at launch. Calling it "never provisioned" would report a
    // regression as the expected state of an opted-out host.
    const error = expectUnavailable(
      fakeFs({ rootEntries: ['current', 'chromium_headless_shell-1223'], executable: 'missing' }),
    );

    expect(error.reason).toBe('unusable');
  });

  test('a dangling symlink → unusable', () => {
    const error = expectUnavailable(
      fakeFs({
        rootEntries: ['current', 'chromium_headless_shell-1223'],
        executable: 'missing',
        descriptor: DESCRIPTOR,
      }),
    );

    expect(error.reason).toBe('unusable');
    expect(error.message).toContain(BROWSER_EXECUTABLE_PATH);
  });

  test('present but not executable → unusable', () => {
    const error = expectUnavailable(
      fakeFs({
        rootEntries: ['chromium_headless_shell-1223'],
        executable: 'not-executable',
        descriptor: DESCRIPTOR,
      }),
    );

    expect(error.reason).toBe('unusable');
    expect(error.message).toContain('not executable');
  });

  test('a launchable binary with no descriptor → unusable', () => {
    const error = expectUnavailable(
      fakeFs({ rootEntries: ['chromium_headless_shell-1223'], executable: 'ok', descriptor: null }),
    );

    expect(error.reason).toBe('unusable');
    expect(error.message).toContain(BROWSER_DESCRIPTOR_PATH);
  });

  test('an unparseable descriptor → unusable', () => {
    const error = expectUnavailable(
      fakeFs({
        rootEntries: ['chromium_headless_shell-1223'],
        executable: 'ok',
        descriptor: 'not json {',
      }),
    );

    expect(error.reason).toBe('unusable');
    expect(error.message).toContain('not valid JSON');
  });

  test('a descriptor missing a field → unusable, naming the field', () => {
    const { revision: _dropped, ...withoutRevision } = JSON.parse(DESCRIPTOR);
    const error = expectUnavailable(
      fakeFs({
        rootEntries: ['chromium_headless_shell-1223'],
        executable: 'ok',
        descriptor: JSON.stringify(withoutRevision),
      }),
    );

    expect(error.reason).toBe('unusable');
    expect(error.message).toContain('revision');
  });

  test('an unrecognised flavour → unusable', () => {
    const error = expectUnavailable(
      fakeFs({
        rootEntries: ['chromium_headless_shell-1223'],
        executable: 'ok',
        descriptor: JSON.stringify({ ...JSON.parse(DESCRIPTOR), flavor: 'chromium-ish' }),
      }),
    );

    expect(error.reason).toBe('unusable');
    expect(error.message).toContain('flavor');
  });
});

describe('moduleArtifactDir', () => {
  test('is per-run: two run keys give two directories', () => {
    const first = moduleArtifactDir('/var/celilo/modules/lunacycle', 'run-1');
    const second = moduleArtifactDir('/var/celilo/modules/lunacycle', 'run-2');

    expect(first).not.toBe(second);
    expect(first).toBe('/var/celilo/modules/lunacycle/screenshots/run-1');
  });

  test('a run key cannot traverse out of the module store', () => {
    expect(moduleArtifactDir('/var/celilo/modules/lunacycle', '../../etc')).toBe(
      '/var/celilo/modules/lunacycle/screenshots/------etc',
    );
  });
});
