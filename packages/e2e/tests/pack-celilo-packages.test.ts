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

  test('leaves deps absent from the version map and non-workspace specs untouched', () => {
    const pkg = {
      dependencies: { '@celilo/x': 'workspace:^', zod: '^3.0.0', '@celilo/y': '^0.1.0' },
    };
    const rewrites = rewriteWorkspacePins(pkg, new Map([['@celilo/known', '1.0.0']]));
    expect(rewrites).toEqual([]);
    expect(pkg.dependencies).toEqual({
      '@celilo/x': 'workspace:^',
      zod: '^3.0.0',
      '@celilo/y': '^0.1.0',
    });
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
