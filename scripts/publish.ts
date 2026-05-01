#!/usr/bin/env bun
/**
 * Publish the celilo workspace packages to npm in dependency order.
 *
 * Reads each package.json in order, skips versions that are already on
 * npm, shows a dry-run for each remaining publish, and asks for
 * confirmation before running the real `bun publish`. Stops on any
 * failure; safe to re-run after a partial publish (skips already-
 * published versions).
 *
 * After publishing, walks every relevant package.json in the monorepo
 * AND in any external projects listed in `.env` (`EXTERNAL_PROJECT_PATHS`,
 * space-separated absolute paths) and bumps `@celilo/*` dependency pins
 * to the just-published versions. Preserves the caret/tilde/exact
 * operator on each entry. `workspace:*` / `workspace:^` references
 * are left alone (they're rewritten at publish time, not at consumer
 * install time).
 *
 * Usage: bun scripts/publish.ts        # via `bun run publish` per package.json
 */

import { execSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';
import { createInterface } from 'node:readline';

// Publish in dependency order: leaves first, then consumers.
const PACKAGES = [
  'packages/cli-display',
  'packages/capabilities',
  'apps/celilo',
  'packages/e2e',
] as const;

const REPO_ROOT = resolve(import.meta.dir, '..');
process.chdir(REPO_ROOT);

const ENV_FILE = join(REPO_ROOT, '.env');

interface PackageJson {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

function readPkg(dir: string): PackageJson {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8'));
}

function isPublished(name: string, version: string): boolean {
  const r = spawnSync('npm', ['view', `${name}@${version}`, 'version'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return r.status === 0;
}

function prompt(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((res) => rl.question(question, (a) => { rl.close(); res(a); }));
}

async function confirm(question: string): Promise<boolean> {
  const reply = await prompt(question);
  return /^[Yy]$/.test(reply.trim());
}

// ─── Phase 1: Publish ──────────────────────────────────────────────

interface PublishResult {
  published: Array<{ name: string; version: string }>;
  skipped: string[];
}

async function runPublishPhase(): Promise<PublishResult> {
  // Refuse to publish from a dirty tree — the bumps we apply afterward
  // become impossible to review or revert if mixed with unrelated work.
  const dirty = execSync('git status --porcelain', { encoding: 'utf-8' }).trim();
  if (dirty) {
    console.error('Working tree has uncommitted changes. Commit or stash first.\n');
    console.error(execSync('git status --short', { encoding: 'utf-8' }));
    process.exit(1);
  }

  console.log('Publish plan (in this order):\n');
  for (const pkg of PACKAGES) {
    const { name, version } = readPkg(pkg);
    console.log(`  ${(name ?? '?').padEnd(32)} ${version ?? '?'}  (${pkg})`);
  }
  console.log();

  if (!(await confirm('Proceed? [y/N] '))) {
    console.log('Aborted.');
    process.exit(0);
  }

  const published: PublishResult['published'] = [];
  const skipped: string[] = [];

  for (const pkg of PACKAGES) {
    const { name, version } = readPkg(pkg);
    if (!name || !version) {
      throw new Error(`${pkg}/package.json missing name or version`);
    }

    if (isPublished(name, version)) {
      console.log(`\n→ ${name}@${version} already on npm — skipping.`);
      skipped.push(`${name}@${version} (already published)`);
      continue;
    }

    console.log('\n──────────────────────────────────────────────');
    console.log(` ${name}@${version}  (${pkg})`);
    console.log('──────────────────────────────────────────────\n');

    spawnSync('bun', ['publish', '--dry-run', '--access', 'public'], {
      cwd: pkg, stdio: 'inherit',
    });

    if (!(await confirm(`\nPublish ${name}@${version} for real? [y/N] `))) {
      console.log('Skipped.');
      skipped.push(`${name}@${version} (manual skip)`);
      continue;
    }

    const r = spawnSync('bun', ['publish', '--access', 'public'], {
      cwd: pkg, stdio: 'inherit',
    });
    if (r.status !== 0) {
      console.error(`✗ Publish failed for ${name}@${version}`);
      process.exit(r.status ?? 1);
    }
    console.log(`✓ Published ${name}@${version}`);
    published.push({ name, version });
  }

  return { published, skipped };
}

// ─── Phase 2: Bump dependent pins ──────────────────────────────────

/**
 * Read `EXTERNAL_PROJECT_PATHS` from .env (space-separated absolute paths).
 * Returns [] if the file is absent or the var is unset — bumping just
 * the in-repo modules is still useful on its own.
 */
function readExternalProjectPaths(): string[] {
  if (!existsSync(ENV_FILE)) return [];
  const content = readFileSync(ENV_FILE, 'utf-8');
  for (const line of content.split('\n')) {
    const m = line.match(/^\s*EXTERNAL_PROJECT_PATHS\s*=\s*(.+?)\s*$/);
    if (!m) continue;
    // Strip optional surrounding quotes; split on whitespace.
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
function findPackageJsons(root: string): string[] {
  const out: string[] = [];
  const SKIP_DIRS = new Set(['node_modules', '.bun', 'dist', '.nx', '.git']);

  function walk(dir: string): void {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return; // unreadable — skip silently
    }
    for (const name of entries) {
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      let st;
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
function bareVersion(spec: string): string {
  return spec.replace(/^[\s^~=><]+/, '').trim();
}

/**
 * Re-apply the same operator that was on the old spec. An exact pin
 * (`"0.1.9"`) stays exact (`"0.1.10"`). A caret pin (`"^0.1.9"`) stays
 * caret (`"^0.1.10"`). Don't widen exact pins to caret silently —
 * that masks a deliberate operator choice.
 */
function withOperator(oldSpec: string, newVersion: string): string {
  // Workspace specs are rewritten by the publisher, not by consumers.
  if (oldSpec.startsWith('workspace:')) return oldSpec;
  // file:/git: protocol specs are deliberate local pins; leave alone.
  if (/^[a-z]+:/.test(oldSpec) && !oldSpec.startsWith('npm:')) return oldSpec;
  const m = oldSpec.match(/^(\^|~|>=|<=|=|>|<)?/);
  const op = m?.[1] ?? '';
  return `${op}${newVersion}`;
}

/**
 * Apply published versions to one package.json. Returns true if any
 * dep was changed. Preserves the file's existing key order and any
 * trailing newline.
 */
function bumpFile(
  path: string,
  published: Map<string, string>,
): { changed: boolean; updates: string[] } {
  const original = readFileSync(path, 'utf-8');
  const pkg = JSON.parse(original) as PackageJson;
  const updates: string[] = [];
  const buckets: Array<keyof PackageJson> = [
    'dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies',
  ];

  for (const bucket of buckets) {
    const deps = pkg[bucket] as Record<string, string> | undefined;
    if (!deps) continue;
    for (const [name, oldSpec] of Object.entries(deps)) {
      const newVersion = published.get(name);
      if (!newVersion) continue;
      // Skip workspace/file specs (left as-is).
      if (oldSpec.startsWith('workspace:')) continue;
      if (/^[a-z]+:/.test(oldSpec) && !oldSpec.startsWith('npm:')) continue;
      // Skip if already pinned to this version (or higher) in the same operator class.
      // Cheap check: if bare version == newVersion, no update.
      if (bareVersion(oldSpec) === newVersion) continue;
      const newSpec = withOperator(oldSpec, newVersion);
      if (newSpec === oldSpec) continue;
      deps[name] = newSpec;
      updates.push(`  ${bucket}.${name}: ${oldSpec} → ${newSpec}`);
    }
  }

  if (updates.length === 0) return { changed: false, updates: [] };

  // Preserve trailing newline; bun/npm/json convention is to end with \n.
  const trailingNl = original.endsWith('\n') ? '\n' : '';
  // 2-space indent matches every existing package.json in this monorepo.
  writeFileSync(path, JSON.stringify(pkg, null, 2) + trailingNl);
  return { changed: true, updates };
}

function runBumpPhase(published: PublishResult['published']): void {
  if (published.length === 0) {
    console.log('\nNo new publishes — skipping dep-bump pass.');
    return;
  }

  const publishedMap = new Map(published.map((p) => [p.name, p.version]));
  const externalPaths = readExternalProjectPaths();

  const roots = [
    join(REPO_ROOT, 'modules'),
    join(REPO_ROOT, 'apps'),
    join(REPO_ROOT, 'packages'),
    ...externalPaths,
  ].filter((p) => existsSync(p));

  console.log('\n──────────────────────────────────────────────');
  console.log(' Bumping consumer pins');
  console.log('──────────────────────────────────────────────');
  console.log(`Published: ${[...publishedMap.entries()].map(([n, v]) => `${n}@${v}`).join(', ')}`);
  console.log(`Searching:`);
  for (const r of roots) console.log(`  ${r}`);
  console.log();

  let changedCount = 0;
  for (const root of roots) {
    for (const pkgPath of findPackageJsons(root)) {
      const { changed, updates } = bumpFile(pkgPath, publishedMap);
      if (changed) {
        const display = relative(REPO_ROOT, pkgPath);
        // For files outside the repo, relative() returns a `../...` —
        // show the absolute path so the user knows what to commit where.
        const shown = display.startsWith('..') ? pkgPath : display;
        console.log(`✎ ${shown}`);
        for (const u of updates) console.log(u);
        changedCount++;
      }
    }
  }

  if (changedCount === 0) {
    console.log('No consumer pins needed updating.');
  } else {
    console.log(`\nUpdated ${changedCount} package.json file(s).`);
    console.log('Review with `git diff` (and in external project paths) before committing.');
    console.log('A `bun install` may be needed in each touched project to refresh its lockfile.');
  }
}

// ─── Phase 3: Update bun's global install ──────────────────────────

/**
 * If the user has any of the just-published packages installed
 * globally (`bun install -g`), update them too. Bun's global install
 * lives at `~/.bun/install/global/package.json`; running
 * `bun update -g <name>` re-resolves and re-installs.
 *
 * Handled separately from the per-project bump because the global
 * install isn't a workspace member — it's bun-managed state — and we
 * want bun itself to drive the update so its global lockfile stays
 * coherent.
 */
function runGlobalUpdatePhase(published: PublishResult['published']): void {
  if (published.length === 0) return;

  const globalPkgPath = join(
    process.env.HOME ?? '',
    '.bun', 'install', 'global', 'package.json',
  );
  if (!existsSync(globalPkgPath)) {
    console.log('\nNo bun global install found — skipping global update pass.');
    return;
  }

  let globalPkg: PackageJson;
  try {
    globalPkg = JSON.parse(readFileSync(globalPkgPath, 'utf-8'));
  } catch (err) {
    // The global package.json has had duplicate-key issues in the wild.
    // Surface but don't fail — the user can fix it manually and re-run.
    console.log(`\nCould not parse ${globalPkgPath}: ${err instanceof Error ? err.message : String(err)}`);
    console.log('Skipping global update pass — fix the file and re-run if needed.');
    return;
  }

  const installedGlobally = new Set(Object.keys(globalPkg.dependencies ?? {}));
  const toUpdate = published.filter((p) => installedGlobally.has(p.name));
  if (toUpdate.length === 0) {
    console.log('\nNo just-published packages are globally installed — skipping global update.');
    return;
  }

  console.log('\n──────────────────────────────────────────────');
  console.log(' Updating bun global install');
  console.log('──────────────────────────────────────────────');
  for (const { name, version } of toUpdate) {
    console.log(`→ bun update -g ${name}  (target: ${version})`);
    const r = spawnSync('bun', ['update', '-g', name], { stdio: 'inherit' });
    if (r.status !== 0) {
      console.log(`✗ bun update -g ${name} failed (exit ${r.status}). Fix manually and re-run if needed.`);
    } else {
      console.log(`✓ ${name} updated globally`);
    }
  }
}

// ─── Main ───────────────────────────────────────────────────────────

const result = await runPublishPhase();

console.log('\n──────────────────────────────────────────────');
console.log(' Publish summary');
console.log('──────────────────────────────────────────────');
if (result.published.length) {
  console.log('Published:');
  for (const p of result.published) console.log(`  ✓ ${p.name}@${p.version}`);
}
if (result.skipped.length) {
  console.log('Skipped:');
  for (const s of result.skipped) console.log(`  - ${s}`);
}
if (!result.published.length && !result.skipped.length) {
  console.log('Nothing to do.');
}

runBumpPhase(result.published);
runGlobalUpdatePhase(result.published);
