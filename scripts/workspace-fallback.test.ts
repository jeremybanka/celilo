import { describe, expect, test } from 'bun:test';
import {
  type WorkspacePackage,
  applyFallbacksToPackageJson,
  bareVersionFromPin,
  listUnpublishedWorkspacePackages,
  planFallbacks,
} from './workspace-fallback';

const CAPS: WorkspacePackage = {
  name: '@celilo/capabilities',
  version: '0.11.0',
  dir: '/repo/packages/capabilities',
};

describe('bareVersionFromPin', () => {
  test.each([
    ['^0.11.0', '0.11.0'],
    ['~0.11.0', '0.11.0'],
    ['0.11.0', '0.11.0'],
    ['=0.11.0', '0.11.0'],
    ['^1.0.0-alpha.1', '1.0.0-alpha.1'],
  ])('%s -> %s', (spec: string, expected: string) => {
    expect(bareVersionFromPin(spec)).toBe(expected);
  });

  // Non-npm and floating specs are deliberate operator choices. Rewriting a
  // `file:` pin would point it somewhere else entirely; "missing from the
  // registry" is not even meaningful for `*`.
  test.each(['file:../x', 'link:../x', 'workspace:*', 'workspace:^', '*', 'latest', '>=1 <2'])(
    'refuses to interpret %s',
    (spec: string) => {
      expect(bareVersionFromPin(spec)).toBeNull();
    },
  );
});

describe('planFallbacks', () => {
  test('redirects a dep pinning the exact unpublished version', () => {
    expect(planFallbacks({ '@celilo/capabilities': '^0.11.0' }, [CAPS])).toEqual([
      { name: '@celilo/capabilities', version: '0.11.0', dir: '/repo/packages/capabilities' },
    ]);
  });

  // THE load-bearing case. On an ordinary PR nothing is unpublished, so the
  // list is empty and every module resolves from the registry exactly as
  // before. If this ever returns a fallback, check-modules.sh has stopped
  // testing what the fleet runs (modules run their bundled copy, celilo#173) and celilo#642's fix has become a
  // bigger bug than celilo#642.
  test('redirects NOTHING when every workspace package is published', () => {
    expect(planFallbacks({ '@celilo/capabilities': '^0.11.0' }, [])).toEqual([]);
  });

  // A pin at a DIFFERENT version than the unpublished one is a module that has
  // not been bumped yet; the registry still has its version, so leave it.
  test('leaves a dep pinned to some other version alone', () => {
    expect(planFallbacks({ '@celilo/capabilities': '^0.10.0' }, [CAPS])).toEqual([]);
  });

  test('ignores third-party deps entirely', () => {
    expect(planFallbacks({ 'drizzle-orm': '^0.30.0', zod: '^3.0.0' }, [CAPS])).toEqual([]);
  });

  test('leaves an already-local file: pin alone', () => {
    expect(
      planFallbacks({ '@celilo/capabilities': 'file:../../../packages/capabilities' }, [CAPS]),
    ).toEqual([]);
  });

  test('handles several unpublished packages at once', () => {
    const cli: WorkspacePackage = {
      name: '@celilo/cli',
      version: '2.0.0',
      dir: '/repo/apps/celilo',
    };
    expect(
      planFallbacks({ '@celilo/capabilities': '^0.11.0', '@celilo/cli': '2.0.0' }, [CAPS, cli]),
    ).toHaveLength(2);
  });
});

describe('applyFallbacksToPackageJson', () => {
  const source = `${JSON.stringify(
    { name: 'm', dependencies: { '@celilo/capabilities': '^0.11.0', zod: '^3.0.0' } },
    null,
    2,
  )}\n`;

  test('rewrites only the named dep, to a file: path', () => {
    const out = JSON.parse(
      applyFallbacksToPackageJson(source, [
        { name: '@celilo/capabilities', version: '0.11.0', dir: '/repo/packages/capabilities' },
      ]),
    );
    expect(out.dependencies['@celilo/capabilities']).toBe('file:/repo/packages/capabilities');
    expect(out.dependencies.zod).toBe('^3.0.0');
  });

  test('returns the source byte-identical when there is nothing to do', () => {
    expect(applyFallbacksToPackageJson(source, [])).toBe(source);
  });
});

describe('listUnpublishedWorkspacePackages', () => {
  // Guards the direction that matters: a probe wrongly reporting "published"
  // reintroduces celilo#642, but a probe wrongly reporting "unpublished" would
  // route real PRs at the workspace and hide broken module code.
  test('returns nothing when the registry has every workspace version', () => {
    expect(listUnpublishedWorkspacePackages(() => true)).toEqual([]);
  });

  test('reports packages the registry does not have, with absolute dirs', () => {
    const missing = listUnpublishedWorkspacePackages(() => false);
    expect(missing.length).toBeGreaterThan(0);
    for (const p of missing) {
      expect(p.name.startsWith('@celilo/')).toBe(true);
      expect(p.version).toMatch(/^\d+\.\d+\.\d+/);
      expect(p.dir.startsWith('/')).toBe(true);
    }
  });
});
