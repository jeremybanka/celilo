import { describe, expect, test } from 'bun:test';
import {
  INSTALL_ROOTS,
  type WorkspacePackage,
  installClosure,
  publishableSet,
  toWorkspacePackage,
  workspaceVersionMap,
} from '../../../scripts/workspace-graph';

// A synthetic workspace mirroring the real graph shape (plus a couple of extra
// nodes) so these tests never touch disk or the live package.json set.
function pkg(
  name: string,
  opts: Partial<Omit<WorkspacePackage, 'name'>> = {},
): WorkspacePackage {
  return {
    name,
    dir: `packages/${name.replace('@celilo/', '')}`,
    version: opts.version ?? '1.0.0',
    isPrivate: opts.isPrivate ?? false,
    runtimeCeliloDeps: opts.runtimeCeliloDeps ?? [],
  };
}

const GRAPH: WorkspacePackage[] = [
  pkg('@celilo/cli-display'),
  pkg('@celilo/capabilities'),
  pkg('@celilo/event-bus'),
  pkg('@celilo/core', { runtimeCeliloDeps: ['@celilo/cli-display'] }),
  pkg('@celilo/cli', {
    runtimeCeliloDeps: [
      '@celilo/capabilities',
      '@celilo/cli-display',
      '@celilo/core',
      '@celilo/event-bus',
    ],
  }),
  pkg('@celilo/e2e', { runtimeCeliloDeps: ['@celilo/cli-display', '@celilo/event-bus'] }),
  pkg('@celilo/visualizer'),
  pkg('@celilo/registry-server', { isPrivate: true }),
];

function orderOf(pkgs: WorkspacePackage[]): string[] {
  return pkgs.map((p) => p.name);
}

/** Assert every dep of every package appears before it. */
function assertTopo(pkgs: WorkspacePackage[]): void {
  const seen = new Set<string>();
  const present = new Set(pkgs.map((p) => p.name));
  for (const p of pkgs) {
    for (const d of p.runtimeCeliloDeps) {
      if (present.has(d)) {
        expect(seen.has(d)).toBe(true);
      }
    }
    seen.add(p.name);
  }
}

describe('installClosure', () => {
  test('includes core — the edge the hardcoded list missed', () => {
    const names = orderOf(installClosure(GRAPH));
    expect(names).toContain('@celilo/core');
  });

  test('closure of the real roots is exactly the 6 install packages', () => {
    const names = new Set(orderOf(installClosure(GRAPH)));
    expect(names).toEqual(
      new Set([
        '@celilo/cli',
        '@celilo/core',
        '@celilo/capabilities',
        '@celilo/cli-display',
        '@celilo/event-bus',
        '@celilo/e2e',
      ]),
    );
    // visualizer has no path from the roots; registry-server is private.
    expect(names.has('@celilo/visualizer')).toBe(false);
    expect(names.has('@celilo/registry-server')).toBe(false);
  });

  test('is topologically ordered (deps before dependents)', () => {
    assertTopo(installClosure(GRAPH));
  });

  test('throws, naming the dep, on an edge to a non-workspace package', () => {
    const broken = [
      pkg('@celilo/cli', { runtimeCeliloDeps: ['@celilo/cor'] }), // typo
      pkg('@celilo/event-bus'),
      pkg('@celilo/e2e'),
    ];
    expect(() => installClosure(broken)).toThrow(/@celilo\/cor/);
  });
});

describe('publishableSet', () => {
  test('includes every non-private package (mcp/visualizer/core), excludes private', () => {
    const names = new Set(orderOf(publishableSet(GRAPH)));
    expect(names.has('@celilo/visualizer')).toBe(true);
    expect(names.has('@celilo/core')).toBe(true);
    expect(names.has('@celilo/registry-server')).toBe(false);
  });

  test('is topologically ordered — a dep is never published after its dependent', () => {
    assertTopo(publishableSet(GRAPH));
  });

  test('throws on a dependency cycle', () => {
    const cyclic = [
      pkg('@celilo/a', { runtimeCeliloDeps: ['@celilo/b'] }),
      pkg('@celilo/b', { runtimeCeliloDeps: ['@celilo/a'] }),
    ];
    expect(() => publishableSet(cyclic)).toThrow(/cycle/i);
  });
});

describe('toWorkspacePackage', () => {
  test('collects @celilo runtime deps from dependencies/peer/optional, not dev', () => {
    const wp = toWorkspacePackage('packages/x', {
      name: '@celilo/x',
      version: '2.0.0',
      dependencies: { '@celilo/a': 'workspace:^', lodash: '^4' },
      peerDependencies: { '@celilo/b': 'workspace:^' },
      devDependencies: { '@celilo/c': 'workspace:^' },
    });
    expect(wp.runtimeCeliloDeps.sort()).toEqual(['@celilo/a', '@celilo/b']);
    expect(wp.version).toBe('2.0.0');
    expect(wp.isPrivate).toBe(false);
  });

  test('marks private packages', () => {
    expect(toWorkspacePackage('packages/x', { name: '@celilo/x', private: true }).isPrivate).toBe(
      true,
    );
  });
});

describe('workspaceVersionMap', () => {
  test('maps every named package regardless of dep edges', () => {
    const m = workspaceVersionMap(GRAPH);
    expect(m.get('@celilo/core')).toBe('1.0.0');
    expect(m.get('@celilo/registry-server')).toBe('1.0.0');
    expect(m.size).toBe(GRAPH.length);
  });
});

describe('INSTALL_ROOTS', () => {
  test('is the three global-installed packages', () => {
    expect([...INSTALL_ROOTS]).toEqual(['@celilo/cli', '@celilo/event-bus', '@celilo/e2e']);
  });
});
