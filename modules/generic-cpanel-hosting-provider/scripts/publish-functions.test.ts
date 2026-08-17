import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MissingProviderInputError } from '@celilo/capabilities';
import { createMockFetcher, createMockRunner, createSilentLogger } from '@celilo/capabilities';
import { parseAccount, parseSecretMap, spaFallbackHtaccess } from './cpanel-core';
import type { Publication } from './publications';
import { createCpanelExternalWeb } from './publish-functions';

const ACCOUNTS = { 'example.com': 'theglo18@example.com:7822' };

/** A 2-file build directory, like a real static site's dist/. */
function makeSourceDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'celilo-ext-web-src-'));
  writeFileSync(join(dir, 'index.html'), '<html>hi</html>');
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)');
  return dir;
}

const DOCROOT_RESPONSE = {
  match: 'documentroot',
  result: { ok: true, stdout: '/home/theglo18/example.com', stderr: '' },
};
const TAR_RESPONSE = { match: /^tar -cf /, result: { ok: true, stdout: '', stderr: '' } };
const UPLOAD_RESPONSE = { match: /^cat .* \| ssh /, result: { ok: true, stdout: '', stderr: '' } };
const HTACCESS_RESPONSE = { match: '.htaccess', result: { ok: true, stdout: '', stderr: '' } };
const SERVES_200 = { match: 'https://example.com', status: 200 };

function subject(overrides: Partial<Parameters<typeof createCpanelExternalWeb>[0]> = {}) {
  const runner = createMockRunner([
    DOCROOT_RESPONSE,
    HTACCESS_RESPONSE,
    TAR_RESPONSE,
    UPLOAD_RESPONSE,
  ]);
  const fetcher = createMockFetcher([SERVES_200]);
  // The publication ledger, captured instead of shelled out to celilo. It is
  // what lets `on_consumer_removed` find a directory on an off-fleet host again
  // (openspec/changes/consumer-removal-cleanup).
  const written: Publication[][] = [];
  return {
    runner,
    fetcher,
    written,
    web: createCpanelExternalWeb({
      accounts: ACCOUNTS,
      docrootOverrides: {},
      runner: runner.run,
      fetchImpl: fetcher.fetch,
      logger: createSilentLogger(),
      stagingDir: mkdtempSync(join(tmpdir(), 'celilo-ext-web-stage-')),
      consumerModuleId: 'tango-nexus',
      publications: [],
      writePublications: (publications) => written.push(publications),
      ...overrides,
    }),
  };
}

describe('parseAccount', () => {
  test('splits user@host:port, defaulting the port to 22', () => {
    expect(parseAccount('theglo18@example.com:7822')).toEqual({
      ipv4_address: 'example.com',
      user: 'theglo18',
      port: 7822,
    });
    expect(parseAccount('bob@10.0.0.5')).toEqual({
      ipv4_address: '10.0.0.5',
      user: 'bob',
      port: 22,
    });
  });

  test('rejects coordinates with no user or a bad port', () => {
    expect(() => parseAccount('example.com')).toThrow(/Invalid account coordinates/);
    expect(() => parseAccount('bob@example.com:0')).toThrow(/Invalid port/);
  });
});

describe('parseSecretMap', () => {
  test('parses the JSON-stringified string-map, tolerating junk', () => {
    expect(parseSecretMap('{"a.com":"bob@a.com:22"}')).toEqual({ 'a.com': 'bob@a.com:22' });
    expect(parseSecretMap(undefined)).toEqual({});
    expect(parseSecretMap('not json')).toEqual({});
    expect(parseSecretMap('[1,2]')).toEqual({});
  });
});

describe('publishStaticSite', () => {
  test('resolves the docroot from cPanel userdata and tars into <docroot><path>', async () => {
    const { web, runner } = subject();
    const result = await web.publishStaticSite({
      path: '/nexus',
      sourceDir: makeSourceDir(),
      hostname: 'example.com',
    });

    expect(result).toEqual({ success: true, path: '/nexus', filesUploaded: 2 });

    const docrootLookup = runner.calls[0].cmd;
    expect(docrootLookup).toContain('theglo18@example.com');
    expect(docrootLookup).toContain('-p 7822');
    expect(docrootLookup).toContain('.cpanel/userdata/example.com');

    const upload = runner.calls.find((c) => c.cmd.includes('tar -xf -'));
    expect(upload?.cmd).toContain("'/home/theglo18/example.com/nexus'");
    // ADDITIVE: the destination is created and unpacked over, never wiped.
    expect(upload?.cmd).not.toContain('rm -rf');
  });

  test('prefers an explicit docroot override over the cPanel lookup', async () => {
    const { web, runner } = subject({
      docrootOverrides: { 'example.com': '/srv/custom/' },
    });
    await web.publishStaticSite({
      path: '/nexus',
      sourceDir: makeSourceDir(),
      hostname: 'example.com',
    });
    expect(runner.calls.some((c) => c.cmd.includes('userdata'))).toBe(false);
    expect(runner.calls.find((c) => c.cmd.includes('tar -xf -'))?.cmd).toContain(
      "'/srv/custom/nexus'",
    );
  });

  test('an unknown hostname throws MissingProviderInputError at the add_account ensure', async () => {
    const { web } = subject({ accounts: {} });
    const attempt = web.publishStaticSite({
      path: '/nexus',
      sourceDir: makeSourceDir(),
      hostname: 'unknown.com',
    });
    await expect(attempt).rejects.toThrow(MissingProviderInputError);
    await attempt.catch((e: MissingProviderInputError) => {
      expect(e.ensureId).toBe('add_account');
      expect(e.value).toBe('unknown.com');
      expect(e.providerModuleId).toBe('generic-cpanel-hosting-provider');
    });
  });

  test('rejects the docroot root before writing anything', async () => {
    const { web, runner } = subject();
    await expect(
      web.publishStaticSite({ path: '/', sourceDir: makeSourceDir(), hostname: 'example.com' }),
    ).rejects.toThrow(/collide/);
    expect(runner.calls).toHaveLength(0);
  });

  test('throws when the published route does not serve (authoritative publish)', async () => {
    const runner = createMockRunner([
      DOCROOT_RESPONSE,
      HTACCESS_RESPONSE,
      TAR_RESPONSE,
      UPLOAD_RESPONSE,
    ]);
    const fetcher = createMockFetcher([{ match: 'https://example.com', status: 404 }]);
    const web = createCpanelExternalWeb({
      accounts: ACCOUNTS,
      docrootOverrides: {},
      runner: runner.run,
      fetchImpl: fetcher.fetch,
      logger: createSilentLogger(),
      stagingDir: mkdtempSync(join(tmpdir(), 'celilo-ext-web-stage-')),
      consumerModuleId: 'tango-nexus',
      publications: [],
      writePublications: () => {},
    });
    await expect(
      web.publishStaticSite({
        path: '/nexus',
        sourceDir: makeSourceDir(),
        hostname: 'example.com',
      }),
    ).rejects.toThrow(/returned 404/);
  });

  // The ledger is what the removal hook reads to find a directory on a host
  // celilo does not govern. Recorded only after the route actually serves —
  // an entry for a publish that failed would send the hook deleting something
  // it never wrote (openspec/changes/consumer-removal-cleanup).
  test('records the publication against the calling module, after it serves', async () => {
    const { web, written } = subject();
    await web.publishStaticSite({
      path: '/nexus',
      sourceDir: makeSourceDir(),
      hostname: 'example.com',
    });

    expect(written.at(-1)).toEqual([
      {
        module_id: 'tango-nexus',
        hostname: 'example.com',
        path: '/nexus',
        destination: expect.stringContaining('/nexus'),
      },
    ]);
  });

  test('writes a route-scoped .htaccess only when spaFallback is set', async () => {
    const withFallback = subject();
    await withFallback.web.publishStaticSite({
      path: '/nexus',
      sourceDir: makeSourceDir(),
      hostname: 'example.com',
      spaFallback: true,
    });
    const write = withFallback.runner.calls.find((c) => c.cmd.includes('.htaccess'));
    expect(write?.cmd).toContain('/home/theglo18/example.com/nexus/.htaccess');
    expect(write?.input).toBe(spaFallbackHtaccess('/nexus'));
    expect(write?.input).toContain('RewriteBase /nexus/');
    expect(write?.input).toContain('RewriteRule . /nexus/index.html [L]');

    const without = subject();
    await without.web.publishStaticSite({
      path: '/nexus',
      sourceDir: makeSourceDir(),
      hostname: 'example.com',
    });
    // Default preserves the host's real 404s under the route.
    expect(without.runner.calls.some((c) => c.cmd.includes('.htaccess'))).toBe(false);
  });
});
