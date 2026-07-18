/**
 * Recurrence gate for ISS-0103.
 *
 * The e2e packer (pack-celilo-packages.ts) used to trust `bun pm pack` to
 * expand `workspace:^` deps — but bun expands from the bun.lock's recorded
 * version, which goes stale after a cross-caret version bump and pins
 * dependents to an unresolvable old range (a 0.3→0.4 capabilities bump left
 * packed cli pinning `^0.3.0`, excluding the 0.4.x the sim served).
 *
 * The fix rewrites `workspace:^` ourselves from the live workspace versions.
 * These tests pin that behavior so the stale-lock class can't silently return.
 */

import { execSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { rewriteWorkspacePins } from '../scripts/pack-celilo-packages';

describe('rewriteWorkspacePins (ISS-0103 — explicit workspace:^ rewrite)', () => {
  test('workspace:^ → ^<version> from the map', () => {
    const pkg = { dependencies: { '@celilo/capabilities': 'workspace:^' } };
    const rewrites = rewriteWorkspacePins(pkg, new Map([['@celilo/capabilities', '0.4.2']]));
    expect(pkg.dependencies['@celilo/capabilities']).toBe('^0.4.2');
    expect(rewrites).toEqual([
      { depName: '@celilo/capabilities', oldSpec: 'workspace:^', newSpec: '^0.4.2' },
    ]);
  });

  test('workspace:~ → ~<version>; workspace:* → *; explicit version passes through', () => {
    const pkg = {
      dependencies: {
        '@celilo/a': 'workspace:~',
        '@celilo/b': 'workspace:*',
        '@celilo/c': 'workspace:1.2.3',
      },
    };
    rewriteWorkspacePins(
      pkg,
      new Map([
        ['@celilo/a', '0.4.2'],
        ['@celilo/b', '0.4.2'],
        ['@celilo/c', '0.4.2'],
      ]),
    );
    expect(pkg.dependencies).toEqual({
      '@celilo/a': '~0.4.2',
      '@celilo/b': '*',
      '@celilo/c': '1.2.3',
    });
  });

  test('leaves non-workspace specs (concrete/caret) untouched', () => {
    const pkg = {
      dependencies: { zod: '^3.0.0', '@celilo/y': '^0.1.0' },
    };
    const rewrites = rewriteWorkspacePins(pkg, new Map([['@celilo/known', '1.0.0']]));
    expect(rewrites).toEqual([]);
    expect(pkg.dependencies).toEqual({ zod: '^3.0.0', '@celilo/y': '^0.1.0' });
  });

  // The loud-failure backstop (WORKSPACE_PACKAGE_GRAPH.md, Defect 1): a
  // `workspace:` dep the version map can't resolve is a real error — a package
  // dropped from the closure, or a typo'd name — not something to silently skip.
  // Silent-skip is what let @celilo/core survive `workspace:^` into `bun pm pack`
  // and turn npm-consumer-smoke red for days.
  test('throws, naming the dep, on a workspace: dep absent from the version map', () => {
    const pkg = { name: '@celilo/cli', dependencies: { '@celilo/core': 'workspace:^' } };
    expect(() => rewriteWorkspacePins(pkg, new Map([['@celilo/other', '1.0.0']]))).toThrow(
      /@celilo\/core/,
    );
  });

  test('covers all four dependency buckets', () => {
    const pkg = {
      dependencies: { '@celilo/a': 'workspace:^' },
      devDependencies: { '@celilo/b': 'workspace:^' },
      peerDependencies: { '@celilo/c': 'workspace:^' },
      optionalDependencies: { '@celilo/d': 'workspace:^' },
    };
    const versions = new Map([
      ['@celilo/a', '1.0.0'],
      ['@celilo/b', '1.0.0'],
      ['@celilo/c', '1.0.0'],
      ['@celilo/d', '1.0.0'],
    ]);
    expect(rewriteWorkspacePins(pkg, versions)).toHaveLength(4);
  });

  // The exact ISS-0103 scenario: a cross-caret bump (capabilities 0.3 → 0.4)
  // must NOT leave the dependent pinned to the old major.minor — the rewritten
  // range must resolve against the co-packed version.
  test('recurrence gate: cross-dep range resolves against the co-packed version (no stale ^0.3.0)', () => {
    const COPACKED = '0.4.2';
    const pkg = { name: '@celilo/cli', dependencies: { '@celilo/capabilities': 'workspace:^' } };
    rewriteWorkspacePins(pkg, new Map([['@celilo/capabilities', COPACKED]]));
    const pinned = pkg.dependencies['@celilo/capabilities'];

    expect(pinned).toBe('^0.4.2');
    // The co-packed version MUST satisfy the rewritten range...
    expect(Bun.semver.satisfies(COPACKED, pinned)).toBe(true);
    // ...whereas the pre-fix stale pin would not (this is the bug we're gating).
    expect(Bun.semver.satisfies(COPACKED, '^0.3.0-alpha.0')).toBe(false);
  });
});

/**
 * Recurrence gate for ce-3rs.
 *
 * @celilo/e2e's `files[]` ships `registry-server/`, but that dir is a
 * .gitignored build artifact regenerated from the sibling
 * packages/registry-server. A fresh CI checkout has no such dir, so a plain
 * `bun pm pack` produced an e2e tarball WITHOUT the bundle — a monorepo-free
 * consumer's `cele2e build-infra` then died in buildDockerImages
 * ("published without its registry-server bundle"). npm-consumer-smoke was
 * red on this for exactly that reason. The packer now regenerates the bundle
 * first; this gate proves the packed tarball actually carries it.
 */
describe('registry-server bundle is packed into @celilo/e2e (ce-3rs)', () => {
  const e2eDir = join(import.meta.dir, '..');

  test('files[] still declares registry-server/', () => {
    const pkg = JSON.parse(readFileSync(join(e2eDir, 'package.json'), 'utf-8')) as {
      files?: string[];
    };
    expect(pkg.files).toContain('registry-server/');
  });

  test('the pack script ships the registry-server bundle even from a fresh checkout', () => {
    // Simulate a fresh checkout: the gitignored bundle is absent. The real
    // pack script (not this test) must regenerate it — that's the fix under
    // gate. Invoke the script end-to-end so removing its
    // ensureRegistryServerBundle call fails here.
    rmSync(join(e2eDir, 'registry-server'), { recursive: true, force: true });

    const dest = mkdtempSync(join(tmpdir(), 'e2e-pack-'));
    try {
      execSync(`bun run ${join('scripts', 'pack-celilo-packages.ts')} --dest=${dest}`, {
        cwd: e2eDir,
        stdio: 'ignore',
      });
      const tgz = readdirSync(dest).find((f) => f.startsWith('celilo-e2e-') && f.endsWith('.tgz'));
      expect(tgz).toBeDefined();
      const listing = execSync(`tar tzf ${join(dest, tgz as string)}`, { encoding: 'utf-8' });
      expect(listing).toContain('package/registry-server/src/');
    } finally {
      rmSync(dest, { recursive: true, force: true });
    }
  });
});
