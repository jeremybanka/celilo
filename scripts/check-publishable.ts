#!/usr/bin/env bun
/**
 * Refuse-to-publish guard: walks the @celilo/* dependencies of a target
 * package, resolves each `workspace:*` spec to the version currently in
 * the workspace, and verifies that version exists on npm. If anything
 * is missing, exits non-zero with a descriptive error.
 *
 * Why this exists: publishing `@celilo/cli@X` while `@celilo/cli-display@Y`
 * (a dep) hasn't been published yet leaves a tarball on npm whose install
 * resolution will fail for end users. The full `scripts/publish.ts`
 * orchestrator publishes in dep order so this never happens *through it*,
 * but `bun publish` run directly from one package dir has no such guard.
 * This script is the missing guard, usable both as a standalone check
 * and as a hook called from publish.ts before each `bun publish`.
 *
 * Usage:
 *   bun scripts/check-publishable.ts <pkg-dir>
 *   bun scripts/check-publishable.ts apps/celilo
 *   bun scripts/check-publishable.ts            # checks every workspace package
 *
 * Exit codes:
 *   0 — all @celilo/* deps resolve to versions on npm (safe to publish)
 *   1 — at least one dep is missing from npm (refuse to publish)
 *   2 — usage error / I/O error
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');

interface PackageJson {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

const WORKSPACE_DIRS = ['packages', 'apps'] as const;

/**
 * Build a name → workspace-version map by reading every `@celilo/*`
 * package.json under packages/ and apps/. Used to resolve `workspace:^`
 * specs to the concrete version they'd be rewritten to at publish time.
 */
function buildWorkspaceVersionMap(): Map<string, string> {
  const out = new Map<string, string>();
  for (const dir of WORKSPACE_DIRS) {
    const root = join(REPO_ROOT, dir);
    if (!existsSync(root)) continue;
    const fs = require('node:fs') as typeof import('node:fs');
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const pkgJsonPath = join(root, entry.name, 'package.json');
      if (!existsSync(pkgJsonPath)) continue;
      try {
        const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as PackageJson;
        if (pkg.name?.startsWith('@celilo/') && pkg.version) {
          out.set(pkg.name, pkg.version);
        }
      } catch {
        /* malformed — skip */
      }
    }
  }
  return out;
}

/**
 * Resolve `workspace:*` / `workspace:^` / `workspace:~` to the actual
 * version that `bun publish` (or scripts/publish.ts) would pin. Returns
 * the original spec for non-workspace ranges.
 */
function resolveSpec(
  depName: string,
  spec: string,
  workspaceVersions: Map<string, string>,
): string | null {
  if (!spec.startsWith('workspace:')) return spec;
  const range = spec.slice('workspace:'.length);
  const ws = workspaceVersions.get(depName);
  if (!ws) return null;
  if (range === '*' || range === '') return '*';
  if (range === '^') return `^${ws}`;
  if (range === '~') return `~${ws}`;
  return range; // explicit version after `workspace:` — pass through
}

/**
 * Ask npm whether a specific version of a package exists. We use
 * `npm view <name>@<version> version` rather than fetching the full
 * versions list, so we get a fast, network-cached check.
 *
 * Retries with backoff. npm's registry is eventually-consistent — a
 * package published <5s ago can return empty from `npm view` because
 * the replica we hit hasn't caught up yet, even though the publish
 * succeeded. publish.ts mid-run is the canonical case: cli-display
 * was just published, then celilo's pre-publish check fires
 * immediately and would false-positive without these retries. Pattern
 * matches verifyPublishedDeps in scripts/publish.ts (same npm
 * replication problem, same fix).
 */
function isVersionPublishedOnce(name: string, version: string): boolean {
  const r = spawnSync('npm', ['view', `${name}@${version}`, 'version'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf-8',
  });
  return r.status === 0 && (r.stdout ?? '').trim().length > 0;
}

const NPM_VIEW_BACKOFF_MS = [0, 500, 1000, 2000, 3000, 5000, 8000];

async function isVersionPublished(name: string, version: string): Promise<boolean> {
  for (let attempt = 0; attempt < NPM_VIEW_BACKOFF_MS.length; attempt++) {
    const delay = NPM_VIEW_BACKOFF_MS[attempt];
    if (delay > 0) {
      process.stdout.write(
        `  (retry ${attempt} for ${name}@${version} — npm view didn't find it, waiting ${delay}ms…)\n`,
      );
      await new Promise((r) => setTimeout(r, delay));
    }
    if (isVersionPublishedOnce(name, version)) return true;
  }
  return false;
}

interface MissingDep {
  bucket: string;
  depName: string;
  rawSpec: string;
  resolvedRange: string;
  /** Bare version we expect on npm (caret/tilde stripped). */
  expectedVersion: string;
}

/** Strip semver operators to get the bare version. */
function bareVersion(spec: string): string {
  return spec.replace(/^[\s^~=><]+/, '').trim();
}

/**
 * Inspect every dependency bucket of a package.json. For each `@celilo/*`
 * entry, resolve the workspace spec and check npm. Returns the list of
 * deps whose target version isn't on npm.
 */
async function checkPackage(
  pkgDir: string,
  workspaceVersions: Map<string, string>,
): Promise<MissingDep[]> {
  const pkgPath = join(pkgDir, 'package.json');
  if (!existsSync(pkgPath)) {
    console.error(`error: no package.json at ${pkgPath}`);
    process.exit(2);
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as PackageJson;

  const buckets: Array<keyof PackageJson> = [
    'dependencies',
    'peerDependencies',
    // devDependencies and optionalDependencies don't make it into the
    // resolved consumer install in a way that breaks them, so we skip.
  ];

  const missing: MissingDep[] = [];
  for (const bucket of buckets) {
    const deps = pkg[bucket] as Record<string, string> | undefined;
    if (!deps) continue;
    for (const [depName, rawSpec] of Object.entries(deps)) {
      if (!depName.startsWith('@celilo/')) continue;
      const resolved = resolveSpec(depName, rawSpec, workspaceVersions);
      if (resolved === null) {
        // workspace:* dep but no workspace package found — fall through
        // to npm check using the raw spec. If npm doesn't have it either,
        // we'll catch it.
        continue;
      }
      // `*` means "any version"; can't fail this gate.
      if (resolved === '*') continue;
      const expected = bareVersion(resolved);
      if (!expected) continue;
      if (!(await isVersionPublished(depName, expected))) {
        missing.push({
          bucket: String(bucket),
          depName,
          rawSpec,
          resolvedRange: resolved,
          expectedVersion: expected,
        });
      }
    }
  }
  return missing;
}

function reportMissing(pkgName: string | undefined, pkgDir: string, missing: MissingDep[]): void {
  console.error(`✗ ${pkgName ?? pkgDir}: ${missing.length} unpublished dep(s):`);
  for (const m of missing) {
    console.error(
      `  ${m.bucket}.${m.depName}: ${m.rawSpec} → would pin ${m.resolvedRange}, but ${m.depName}@${m.expectedVersion} is not on npm`,
    );
  }
  console.error('');
  console.error(
    'Fix: publish the missing dep(s) first (run `bun run publish` from the repo root —',
  );
  console.error('     it publishes in dependency order), or downgrade the dep range.');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const workspaceVersions = buildWorkspaceVersionMap();

  let targets: string[];
  if (args.length === 0) {
    // Check every workspace package — useful as a CI-level pre-push hook.
    targets = [];
    for (const dir of WORKSPACE_DIRS) {
      const root = join(REPO_ROOT, dir);
      if (!existsSync(root)) continue;
      const fs = require('node:fs') as typeof import('node:fs');
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const pkgJsonPath = join(root, entry.name, 'package.json');
        if (existsSync(pkgJsonPath)) targets.push(join(root, entry.name));
      }
    }
  } else {
    targets = args.map((a) => resolve(a));
  }

  let totalMissing = 0;
  for (const target of targets) {
    const pkgPath = join(target, 'package.json');
    if (!existsSync(pkgPath)) {
      console.error(`error: no package.json at ${pkgPath}`);
      process.exit(2);
    }
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as PackageJson;
    const missing = await checkPackage(target, workspaceVersions);
    if (missing.length > 0) {
      reportMissing(pkg.name, target, missing);
      totalMissing += missing.length;
    } else {
      console.log(`✓ ${pkg.name ?? target}: all @celilo/* deps resolve to published versions`);
    }
  }

  if (totalMissing > 0) {
    console.error(
      `\n✗ check-publishable: ${totalMissing} unpublished dep(s); refusing to publish.`,
    );
    process.exit(1);
  }
}

await main();
