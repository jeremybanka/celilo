/**
 * Pure-read utilities shared across the publish planner + executor.
 *
 * Nothing here mutates state — these helpers query npm / git / fs to
 * inform planning decisions. The planner is "logically pure" (same
 * world state → same plan) even though it makes I/O calls, because
 * everything in this file is a read.
 *
 * Write-side helpers (rewriteWorkspaceDeps, restorePackageJson, etc.)
 * live alongside the executors in their respective phase files.
 */

import { execSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { PackageJson, WorkspaceVersionMap } from './types';

// Publish in dependency order: leaves first, then consumers.
// Exported so tests can construct a synthetic packages list against the
// same shape; runtime always uses these in this exact order.
export const PACKAGES = [
  'packages/cli-display',
  'packages/capabilities',
  'packages/event-bus',
  'apps/celilo',
  'packages/e2e',
] as const;

// REPO_ROOT discovery — this file lives at
// apps/celilo/src/cli/commands/publish/helpers.ts, six dirs deep.
// Kept as a relative path (matches existing convention in
// services/module-types-drift.test.ts and friends) rather than
// `git rev-parse` to avoid a subprocess on every publish startup.
export const REPO_ROOT = resolve(import.meta.dir, '../../../../../..');

export const ENV_FILE = join(REPO_ROOT, '.env');

/** npm dist-tag used by --alpha publishes. */
export const ALPHA_TAG = 'alpha';

export function readPkg(dir: string): PackageJson {
  return JSON.parse(readFileSync(join(REPO_ROOT, dir, 'package.json'), 'utf-8'));
}

export function isPublished(name: string, version: string): boolean {
  const r = spawnSync('npm', ['view', `${name}@${version}`, 'version'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return r.status === 0;
}

/**
 * Parse `<name>@<version>` — handles scoped names where the package
 * name itself starts with `@` (e.g. `@celilo/e2e@0.7.14-alpha.3`).
 */
export function parsePackageSpec(spec: string): { name: string; version: string } {
  const lastAt = spec.lastIndexOf('@');
  if (lastAt <= 0) {
    throw new Error(`Invalid package spec "${spec}". Expected "<name>@<version>".`);
  }
  return {
    name: spec.slice(0, lastAt),
    version: spec.slice(lastAt + 1),
  };
}

export function stripAlphaSuffix(version: string): string {
  return version.replace(/-alpha\.\d+$/, '');
}

export function isAlphaVersion(version: string): boolean {
  return /-alpha\.\d+$/.test(version);
}

export function currentGitHead(): string {
  return execSync('git rev-parse HEAD', { encoding: 'utf-8', cwd: REPO_ROOT }).trim();
}

/**
 * Find the most recent commit touching any of the given pathspecs. Used
 * by the stale-version check to compare "last src change" vs "last
 * package.json change."
 */
export function lastCommitTouching(pathspec: string[]): string | null {
  const r = spawnSync('git', ['log', '-1', '--format=%H', '--', ...pathspec], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf-8',
  });
  if (r.status !== 0) return null;
  const sha = r.stdout.trim();
  return sha || null;
}

export function isAncestor(maybeAncestor: string, descendant: string): boolean {
  const r = spawnSync('git', ['merge-base', '--is-ancestor', maybeAncestor, descendant], {
    cwd: REPO_ROOT,
    stdio: 'ignore',
  });
  return r.status === 0;
}

export function buildWorkspaceVersionMap(): WorkspaceVersionMap {
  const m = new Map<string, string>();
  for (const pkg of PACKAGES) {
    const { name, version } = readPkg(pkg);
    if (name && version) m.set(name, version);
  }
  return m;
}

/**
 * Next alpha number for `<semverCore>-alpha.N` on npm. Returns 0 if no
 * alphas exist for this core (or the package isn't on npm yet). Matches
 * the spec: N auto-increments per X.Y.Z, resets when the publisher bumps
 * the core.
 */
export function nextAlphaNumber(name: string, semverCore: string): number {
  const r = spawnSync('npm', ['view', name, 'versions', '--json'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf-8',
  });
  if (r.status !== 0) return 0;
  let versions: string[];
  try {
    const parsed = JSON.parse(r.stdout || '[]');
    versions = Array.isArray(parsed) ? parsed : [String(parsed)];
  } catch {
    return 0;
  }
  const re = new RegExp(`^${semverCore.replace(/\./g, '\\.')}-alpha\\.(\\d+)$`);
  let max = -1;
  for (const v of versions) {
    const m = v.match(re);
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (n > max) max = n;
    }
  }
  return max + 1;
}

/**
 * Did this package's source change since the last alpha publish?
 *
 * Compares the prior alpha's `gitHead` (stamped onto package.json
 * before each publish by the executor) with the current HEAD for files
 * in this package. If unchanged, the planner marks the package as
 * "skip — no source changes." Conservative: any signal we can't read
 * cleanly (no gitHead on prior alpha, prior gitHead unreachable in
 * this clone) defaults to publish.
 */
export function alphaSkipDecision(
  pkg: string,
  name: string,
  semverCore: string,
  nextN: number,
): { skip: false; reason?: string } | { skip: true; reason: string } {
  if (nextN === 0) return { skip: false };
  const priorVersion = `${semverCore}-alpha.${nextN - 1}`;
  const r = spawnSync('npm', ['view', `${name}@${priorVersion}`, 'gitHead'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf-8',
  });
  if (r.status !== 0) return { skip: false };
  const priorHead = r.stdout.trim();
  if (!priorHead) {
    return { skip: false, reason: `no gitHead on ${name}@${priorVersion}; publishing` };
  }
  const log = spawnSync(
    'git',
    ['log', '--format=%H', `${priorHead}..HEAD`, '--', pkg, `:(exclude)${pkg}/node_modules`],
    { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf-8' },
  );
  if (log.status !== 0) {
    return {
      skip: false,
      reason: `prior gitHead ${priorHead.slice(0, 8)} unreachable; publishing`,
    };
  }
  if (log.stdout.trim() === '') {
    return {
      skip: true,
      reason: `no source changes since ${priorVersion} (gitHead ${priorHead.slice(0, 8)})`,
    };
  }
  return { skip: false };
}

/**
 * List every publishable module under modules/. Excludes `archive/`
 * (operator-confirmed: not publishable) and any dir lacking a
 * manifest.yml.
 */
export function listModuleDirs(): string[] {
  const modulesRoot = join(REPO_ROOT, 'modules');
  if (!existsSync(modulesRoot)) return [];
  const out: string[] = [];
  for (const name of readdirSync(modulesRoot)) {
    if (name === 'archive') continue;
    const dir = join(modulesRoot, name);
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(dir);
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;
    if (!existsSync(join(dir, 'manifest.yml'))) continue;
    out.push(dir);
  }
  return out;
}

/**
 * Read `EXTERNAL_PROJECT_PATHS` from .env (space-separated absolute paths).
 * Returns [] if the file is absent or the var is unset — bumping just
 * the in-repo modules is still useful on its own.
 */
export function readExternalProjectPaths(): string[] {
  if (!existsSync(ENV_FILE)) return [];
  const content = readFileSync(ENV_FILE, 'utf-8');
  for (const line of content.split('\n')) {
    const m = line.match(/^\s*EXTERNAL_PROJECT_PATHS\s*=\s*(.+?)\s*$/);
    if (!m) continue;
    const raw = m[1].replace(/^["']|["']$/g, '');
    return raw.split(/\s+/).filter(Boolean);
  }
  return [];
}

/**
 * Recursively find every package.json under a root, skipping
 * node_modules and common build-output dirs (so we don't try to rewrite
 * lock-installed copies — those get refreshed by `bun install`).
 */
export function findPackageJsons(root: string): string[] {
  const out: string[] = [];
  const SKIP_DIRS = new Set(['node_modules', '.bun', 'dist', '.nx', '.git']);

  function walk(dir: string): void {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (name === 'package.json') {
        out.push(full);
      }
    }
  }
  walk(root);
  return out;
}

/** Strip semver operators (^, ~, =, >=, etc.) to get the bare version. */
export function bareVersion(spec: string): string {
  return spec.replace(/^[\s^~=><]+/, '').trim();
}

/**
 * Re-apply the same operator that was on the old spec. An exact pin
 * (`"0.1.9"`) stays exact (`"0.1.10"`). A caret pin (`"^0.1.9"`) stays
 * caret (`"^0.1.10"`). Don't widen exact pins to caret silently —
 * that masks a deliberate operator choice.
 */
export function withOperator(oldSpec: string, newVersion: string): string {
  if (oldSpec.startsWith('workspace:')) return oldSpec;
  if (/^[a-z]+:/.test(oldSpec) && !oldSpec.startsWith('npm:')) return oldSpec;
  const m = oldSpec.match(/^(\^|~|>=|<=|=|>|<)?/);
  const op = m?.[1] ?? '';
  return `${op}${newVersion}`;
}

/**
 * Read the installed version of `<name>` from bun's global node_modules.
 * Returns null if the package isn't installed there (or its package.json
 * is unreadable/malformed — we'd rather warn loudly later than crash here).
 */
export function readGlobalInstalledVersion(name: string): string | null {
  const pkgJsonPath = join(
    process.env.HOME ?? '',
    '.bun',
    'install',
    'global',
    'node_modules',
    ...name.split('/'),
    'package.json',
  );
  if (!existsSync(pkgJsonPath)) return null;
  try {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as PackageJson;
    return pkg.version ?? null;
  } catch {
    return null;
  }
}

/**
 * Look up the npm-latest version of every package we manage. Runs
 * regardless of whether anything was published this session — the
 * goal is to drag consumers up to current head, not just to apply
 * the deltas from this run.
 */
export function fetchLatestVersions(): Map<string, string> {
  const out = new Map<string, string>();
  for (const pkg of PACKAGES) {
    const { name } = readPkg(pkg);
    if (!name) continue;
    const r = spawnSync('npm', ['view', name, 'version'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf-8',
    });
    if (r.status !== 0) continue;
    const version = r.stdout.trim();
    if (version) out.set(name, version);
  }
  return out;
}
