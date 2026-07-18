/**
 * Recurrence gate for ce-1bb.
 *
 * Two hand-maintained lists — PACKAGES_TO_PACK (pack-celilo-packages.ts) and
 * PUBLISHED_CELILO_PACKAGES (build.ts) — must both equal the transitive @celilo/*
 * dependency closure of install.sh's roots (cli, event-bus, e2e). They are
 * mirrors of a graph package.json already encodes, so they drift silently: when
 * @celilo/core was added to @celilo/cli, neither list was updated and the sim
 * 404'd core (ce-1bb). This test derives the closure from the workspace and fails
 * if either list drifts, so the next added cross-dep is caught here, not at test
 * time in the simulator.
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PACKAGES_TO_PACK } from '../scripts/pack-celilo-packages';
import { PUBLISHED_CELILO_PACKAGES } from '../src/cli/build';

// Roots that install.sh installs globally:
//   modules/celilo-website/site/public/install.sh
//   `bun add -g @celilo/cli@alpha @celilo/event-bus@alpha @celilo/e2e@alpha`
// The sim must serve these plus their transitive @celilo/* deps. Keep this in
// sync with install.sh if a fourth global root is ever added there.
const INSTALL_SH_ROOTS = ['@celilo/cli', '@celilo/event-bus', '@celilo/e2e'];

function repoRoot(): string {
  let dir = import.meta.dir;
  for (let i = 0; i < 12; i++) {
    if (existsSync(join(dir, 'apps', 'celilo', 'package.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('could not locate the celilo checkout root from the test file');
}

/** name → set of its @celilo/* deps, for every workspace package under apps/* and packages/*. */
function loadCeliloGraph(root: string): Map<string, Set<string>> {
  const graph = new Map<string, Set<string>>();
  for (const container of ['apps', 'packages']) {
    const base = join(root, container);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base)) {
      const pkgJson = join(base, entry, 'package.json');
      if (!existsSync(pkgJson)) continue;
      const json = JSON.parse(readFileSync(pkgJson, 'utf-8')) as {
        name?: string;
        dependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
      };
      if (!json.name?.startsWith('@celilo/')) continue;
      const deps = new Set<string>();
      for (const bucket of [json.dependencies, json.peerDependencies, json.optionalDependencies]) {
        for (const dep of Object.keys(bucket ?? {})) {
          if (dep.startsWith('@celilo/')) deps.add(dep);
        }
      }
      graph.set(json.name, deps);
    }
  }
  return graph;
}

/** Transitive @celilo/* closure of the roots (roots included). */
function closureOf(roots: string[], graph: Map<string, Set<string>>): Set<string> {
  const seen = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const name = stack.pop() as string;
    if (seen.has(name)) continue;
    seen.add(name);
    for (const dep of graph.get(name) ?? []) stack.push(dep);
  }
  return seen;
}

const root = repoRoot();
const graph = loadCeliloGraph(root);
const expected = closureOf(INSTALL_SH_ROOTS, graph);

describe('the two @celilo/* package lists match the derived install.sh closure', () => {
  test('every root is a real workspace package', () => {
    for (const r of INSTALL_SH_ROOTS) {
      expect(graph.has(r)).toBe(true);
    }
  });

  test('PACKAGES_TO_PACK equals the closure (would have caught the missing @celilo/core)', () => {
    const listed = new Set(PACKAGES_TO_PACK.map((p) => p.name));
    expect([...listed].sort()).toEqual([...expected].sort());
  });

  test('PUBLISHED_CELILO_PACKAGES equals the closure', () => {
    expect([...new Set(PUBLISHED_CELILO_PACKAGES)].sort()).toEqual([...expected].sort());
  });

  test('the two lists mirror each other (their docblocks claim they do)', () => {
    const pack = new Set(PACKAGES_TO_PACK.map((p) => p.name));
    const published = new Set<string>(PUBLISHED_CELILO_PACKAGES);
    expect([...pack].sort()).toEqual([...published].sort());
  });

  test('every PACKAGES_TO_PACK path points at that package', () => {
    for (const { name, path } of PACKAGES_TO_PACK) {
      const pkgJson = join(root, path, 'package.json');
      expect(existsSync(pkgJson)).toBe(true);
      const json = JSON.parse(readFileSync(pkgJson, 'utf-8')) as { name?: string };
      expect(json.name).toBe(name);
    }
  });
});
