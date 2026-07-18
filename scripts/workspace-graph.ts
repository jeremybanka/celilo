/**
 * The single derived source of truth for "which `@celilo/*` workspace packages
 * are in the release set, and in what order."
 *
 * Before this module, that question was answered by four hand-maintained lists
 * (`PACKAGES_TO_PACK`, `PUBLISHED_CELILO_PACKAGES`, `publish/helpers.ts PACKAGES`,
 * and a transitive-closure comment) that drifted apart — a new package or a new
 * dependency edge had to be remembered in each one, and forgetting `@celilo/core`
 * turned `npm-consumer-smoke` red for days (see
 * apps/celilo/designs/WORKSPACE_PACKAGE_GRAPH.md).
 *
 * The graph is a pure function of data we already have: the workspace
 * `package.json` files. So we compute it instead of declaring it. The only
 * thing hand-written here is `INSTALL_ROOTS` — exactly what `install.sh`
 * installs globally — because that is genuine input, not a copy.
 *
 * Two derived sets:
 *   - installClosure(): Set A — the runtime-dependency closure of INSTALL_ROOTS.
 *     What the e2e npm simulator must serve so `bun add -g <roots>` resolves.
 *   - publishableSet(): Set B — every non-private workspace package, topologically
 *     ordered (deps before dependents). What `celilo publish` ships.
 *
 * Pure functions take an injected package list (testable with no disk).
 * `readWorkspace()` is the thin I/O wrapper.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const CELILO_SCOPE = '@celilo/';

/**
 * The packages `install.sh` installs globally
 * (`bun add -g @celilo/cli @celilo/event-bus @celilo/e2e`). Roots of the
 * install closure. This is the ONE declared thing — keep it in sync with
 * install.sh (a test pins it) and let everything else derive.
 */
export const INSTALL_ROOTS = ['@celilo/cli', '@celilo/event-bus', '@celilo/e2e'] as const;

/**
 * Workspace glob prefixes that can contain a publishable `@celilo/*` package.
 * The root `workspaces` also lists the module `e2e`/`site`/`server` members, but those are
 * module-internal dev members, never published — so we enumerate only the two
 * dirs where publishable packages live. A publishable package that ever moved
 * elsewhere would be caught by installClosure()'s missing-edge throw.
 */
const PUBLISHABLE_GLOB_DIRS = ['apps', 'packages'] as const;

interface RawPackageJson {
  name?: string;
  version?: string;
  private?: boolean;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  // Accepted but intentionally ignored: dev deps aren't installed by
  // `bun add -g <pkg>` and don't constrain the runtime closure or publish order.
  devDependencies?: Record<string, string>;
}

export interface WorkspacePackage {
  /** Package name, e.g. "@celilo/core". */
  name: string;
  /** Repo-relative directory, e.g. "packages/core". */
  dir: string;
  version: string;
  isPrivate: boolean;
  /**
   * Names of `@celilo/*` runtime deps (dependencies + peer + optional). Runtime
   * only — devDependencies aren't installed by `bun add -g <pkg>` and don't
   * constrain publish order.
   */
  runtimeCeliloDeps: string[];
}

/** PURE: build a WorkspacePackage from a parsed package.json. */
export function toWorkspacePackage(dir: string, json: RawPackageJson): WorkspacePackage {
  const runtimeCeliloDeps: string[] = [];
  for (const bucket of ['dependencies', 'peerDependencies', 'optionalDependencies'] as const) {
    for (const dep of Object.keys(json[bucket] ?? {})) {
      if (dep.startsWith(CELILO_SCOPE)) runtimeCeliloDeps.push(dep);
    }
  }
  return {
    name: json.name ?? '',
    dir,
    version: json.version ?? '',
    isPrivate: json.private === true,
    runtimeCeliloDeps,
  };
}

function indexByName(pkgs: WorkspacePackage[]): Map<string, WorkspacePackage> {
  const byName = new Map<string, WorkspacePackage>();
  for (const p of pkgs) {
    if (p.name) byName.set(p.name, p);
  }
  return byName;
}

/**
 * PURE: topologically sort `subset` so every package appears after its
 * `@celilo/*` runtime deps that are also in `subset`. Deterministic (input
 * order breaks ties). Throws naming the packages left in a dependency cycle.
 */
function topoSort(subset: WorkspacePackage[], label: string): WorkspacePackage[] {
  const inSubset = new Set(subset.map((p) => p.name));
  const emitted = new Set<string>();
  const out: WorkspacePackage[] = [];
  // Repeatedly emit any package whose in-subset celilo deps are all emitted.
  let progress = true;
  while (out.length < subset.length && progress) {
    progress = false;
    for (const p of subset) {
      if (emitted.has(p.name)) continue;
      const deps = p.runtimeCeliloDeps.filter((d) => inSubset.has(d));
      if (deps.every((d) => emitted.has(d))) {
        out.push(p);
        emitted.add(p.name);
        progress = true;
      }
    }
  }
  if (out.length !== subset.length) {
    const stuck = subset.filter((p) => !emitted.has(p.name)).map((p) => p.name);
    throw new Error(`Dependency cycle in ${label} among: ${stuck.join(', ')}`);
  }
  return out;
}

/**
 * PURE: Set A — the runtime-dependency closure of `roots`, topologically
 * ordered. Throws if a package depends on an `@celilo/*` name that is not a
 * workspace package (a typo or a rename that broke an edge) — the loud failure
 * the old hardcoded lists lacked.
 */
export function installClosure(
  pkgs: WorkspacePackage[],
  roots: readonly string[] = INSTALL_ROOTS,
): WorkspacePackage[] {
  const byName = indexByName(pkgs);
  const closure = new Map<string, WorkspacePackage>();
  const visit = (name: string, requiredBy: string): void => {
    const pkg = byName.get(name);
    if (!pkg) {
      throw new Error(
        `${requiredBy} depends on ${name}, which is not a workspace package ` +
          `(typo or broken rename?). Known: ${[...byName.keys()].join(', ')}`,
      );
    }
    if (closure.has(name)) return;
    closure.set(name, pkg);
    for (const dep of pkg.runtimeCeliloDeps) visit(dep, name);
  };
  for (const root of roots) visit(root, 'INSTALL_ROOTS');
  return topoSort([...closure.values()], 'install closure');
}

/**
 * PURE: Set B — every non-private workspace package, topologically ordered
 * (deps before dependents). What `celilo publish` ships. Throws on a cycle.
 */
export function publishableSet(pkgs: WorkspacePackage[]): WorkspacePackage[] {
  const nonPrivate = pkgs.filter((p) => p.name && !p.isPrivate);
  return topoSort(nonPrivate, 'publishable set');
}

/** PURE: full name→version map over all packages (for pin rewriting). */
export function workspaceVersionMap(pkgs: WorkspacePackage[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of pkgs) {
    if (p.name && p.version) m.set(p.name, p.version);
  }
  return m;
}

/**
 * I/O: enumerate the publishable workspace dirs and read each package.json.
 * `repoRoot` is the monorepo root; throws if it doesn't look like one.
 */
export function readWorkspace(repoRoot: string): WorkspacePackage[] {
  const pkgs: WorkspacePackage[] = [];
  for (const globDir of PUBLISHABLE_GLOB_DIRS) {
    const base = join(repoRoot, globDir);
    if (!existsSync(base)) continue;
    for (const name of readdirSync(base)) {
      const pkgJsonPath = join(base, name, 'package.json');
      if (!existsSync(pkgJsonPath)) continue;
      const json = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as RawPackageJson;
      pkgs.push(toWorkspacePackage(join(globDir, name), json));
    }
  }
  if (pkgs.length === 0) {
    throw new Error(`No workspace packages found under ${repoRoot} (not a monorepo root?)`);
  }
  return pkgs;
}
