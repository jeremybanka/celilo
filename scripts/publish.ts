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
 * Usage:
 *   bun run publish                    # publish (preflight first)
 *   bun run publish --dry-run          # preflight report only, no changes
 *   bun run publish --release-touch    # auto-fix module stale-drift, no publish
 *   bun run publish --allow-stale      # skip stale-version safeguards
 *   bun run publish -y / --yes         # auto-confirm prompts
 *
 * Preflight (run automatically at the top of every publish, plus alone via
 * --dry-run) catches the three classes of issue that used to require
 * round-trip-and-retry: dirty working tree, workspace package version
 * stale relative to source commits, and module manifest stale relative
 * to module source commits. All issues are collected and printed at once
 * so the operator can fix everything in one pass.
 */

import { execSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { checkModuleStale } from '../apps/celilo/src/services/module-validator/git-hygiene';

// Publish in dependency order: leaves first, then consumers.
const PACKAGES = [
  'packages/cli-display',
  'packages/capabilities',
  'packages/event-bus',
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

/**
 * Find the most recent commit touching any of the given pathspecs. Used
 * by the stale-version check to compare "last src change" vs "last
 * package.json change."
 */
function lastCommitTouching(pathspec: string[]): string | null {
  const r = spawnSync('git', ['log', '-1', '--format=%H', '--', ...pathspec], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf-8',
  });
  if (r.status !== 0) return null;
  const sha = r.stdout.trim();
  return sha || null;
}

function isAncestor(maybeAncestor: string, descendant: string): boolean {
  const r = spawnSync('git', ['merge-base', '--is-ancestor', maybeAncestor, descendant], {
    cwd: REPO_ROOT,
    stdio: 'ignore',
  });
  return r.status === 0;
}

interface StalenessIssue {
  name: string;
  pkg: string;
  version: string;
  lastSrcCommit: string;
  lastPkgJsonCommit: string;
}

/**
 * Map of workspace package name → current local version. Built once at
 * the top of runPublishPhase and passed to the workspace:^ rewriter so
 * we don't re-read every sibling package.json per publish.
 */
type WorkspaceVersionMap = Map<string, string>;

function buildWorkspaceVersionMap(): WorkspaceVersionMap {
  const m = new Map<string, string>();
  for (const pkg of PACKAGES) {
    const { name, version } = readPkg(pkg);
    if (name && version) m.set(name, version);
  }
  return m;
}

/**
 * Bun's publish-time rewrite of `workspace:^` is unreliable — empirically,
 * it's been baking in `^0.1.0` regardless of the actual current version
 * of the dep. We rewrite explicitly here:
 *   workspace:^   → ^<current-workspace-version>
 *   workspace:~   → ~<current-workspace-version>
 *   workspace:*   → * (passes through; means "any version")
 *   workspace:X.Y.Z → X.Y.Z (explicit; passes through)
 *
 * Returns the original package.json content so the caller can restore
 * after `bun publish` runs. We don't want to commit the rewritten form
 * — `workspace:^` in source is more readable for dev.
 */
interface WorkspaceRewrite {
  depName: string;
  bucket: string;
  oldSpec: string;
  newSpec: string;
}

function rewriteWorkspaceDeps(
  pkg: string,
  versions: WorkspaceVersionMap,
): { original: string; rewrites: WorkspaceRewrite[] } {
  const path = join(REPO_ROOT, pkg, 'package.json');
  const original = readFileSync(path, 'utf-8');
  const parsed = JSON.parse(original) as PackageJson;
  const rewrites: WorkspaceRewrite[] = [];
  const buckets: Array<keyof PackageJson> = [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ];
  for (const bucket of buckets) {
    const deps = parsed[bucket] as Record<string, string> | undefined;
    if (!deps) continue;
    for (const [name, oldSpec] of Object.entries(deps)) {
      if (!oldSpec.startsWith('workspace:')) continue;
      const wsRange = oldSpec.slice('workspace:'.length);
      const targetVersion = versions.get(name);
      if (!targetVersion) {
        // Workspace dep not in our PACKAGES list (or not registered).
        // Leave it alone and let `bun publish` fail loudly.
        continue;
      }
      let newSpec: string;
      if (wsRange === '*' || wsRange === '') newSpec = '*';
      else if (wsRange === '^') newSpec = `^${targetVersion}`;
      else if (wsRange === '~') newSpec = `~${targetVersion}`;
      else newSpec = wsRange; // explicit version after `workspace:` — pass through
      deps[name] = newSpec;
      rewrites.push({ depName: name, bucket: String(bucket), oldSpec, newSpec });
    }
  }
  if (rewrites.length > 0) {
    const trailingNl = original.endsWith('\n') ? '\n' : '';
    writeFileSync(path, JSON.stringify(parsed, null, 2) + trailingNl);
  }
  return { original, rewrites };
}

function restorePackageJson(pkg: string, original: string): void {
  writeFileSync(join(REPO_ROOT, pkg, 'package.json'), original);
}

/**
 * After `bun publish` succeeds, ask npm what dep versions the freshly-
 * published package.json contains. If any rewrite we made didn't make
 * it through to the published artifact, fail loudly — don't silently
 * leave a broken pin on npm (the bug we just spent hours diagnosing).
 */
async function verifyPublishedDeps(
  name: string,
  version: string,
  rewrites: WorkspaceRewrite[],
): Promise<void> {
  // npm's registry replication is eventually-consistent. A package
  // published 1s ago can still return empty for `npm view ... dep.X`
  // even though the publish succeeded. Retry with backoff before
  // declaring failure — only fail if the pin is genuinely WRONG, not
  // just temporarily missing.
  for (const r of rewrites) {
    let actualPin = '';
    let attempt = 0;
    const maxAttempts = 6;
    const delays = [500, 1000, 2000, 3000, 5000, 8000];
    while (attempt < maxAttempts) {
      const result = spawnSync('npm', ['view', `${name}@${version}`, `${r.bucket}.${r.depName}`], {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf-8',
      });
      actualPin = (result.stdout ?? '').trim();
      if (actualPin) break;
      attempt++;
      if (attempt < maxAttempts) {
        const delay = delays[attempt - 1];
        process.stdout.write(
          `  (verify retry ${attempt} for ${r.depName} — npm view returned empty, waiting ${delay}ms…)\n`,
        );
        await new Promise((r2) => setTimeout(r2, delay));
      }
    }
    if (!actualPin) {
      // Distinct from "wrong pin" — npm couldn't tell us either way.
      // Surface this as a verification couldn't-complete rather than a
      // "the publish was wrong" hard fail.
      console.warn(
        `⚠ verify could not read ${name}@${version} ${r.bucket}.${r.depName} from npm after ${maxAttempts} retries. Skipping verify for this dep.`,
      );
      continue;
    }
    if (actualPin !== r.newSpec) {
      console.error(
        `✗ ${name}@${version} published with ${r.depName} pinned at "${actualPin}", expected "${r.newSpec}"`,
      );
      console.error(
        '  The pre-publish workspace:^ rewrite either failed silently or\n' +
          '  bun stripped our edit. Inspect the published artifact and the\n' +
          '  source package.json. The package is on npm with the wrong pin —\n' +
          '  consumers will get a stale dep until you republish.',
      );
      process.exit(1);
    }
  }
}

/**
 * Detect "I bumped source but forgot to bump the version." If a package's
 * current version is already on npm AND there are commits touching the
 * package's source after the last commit that touched its package.json,
 * the publish would silently skip — which is exactly how a feature add
 * never makes it to npm.
 *
 * Heuristic: compare the SHA of the latest commit touching <pkg>/* (minus
 * package.json + node_modules) with the SHA of the latest commit touching
 * <pkg>/package.json. If the src commit is a descendant of the
 * package.json commit, source has moved past the last version bump.
 *
 * False positives: a commit that bumps a dependency in package.json
 * (without changing the "version" field) resets staleness even though the
 * version is still stale relative to the last bump. Acceptable for v1 —
 * the common case (forget-to-bump after a feature commit) is caught.
 */
function checkStaleVersion(pkg: string): StalenessIssue | null {
  const { name, version } = readPkg(pkg);
  if (!name || !version) return null;
  if (!isPublished(name, version)) return null; // not yet on npm; nothing stale
  const lastPkgJson = lastCommitTouching([`${pkg}/package.json`]);
  const lastSrc = lastCommitTouching([
    pkg,
    `:(exclude)${pkg}/package.json`,
    `:(exclude)${pkg}/node_modules`,
  ]);
  if (!lastPkgJson || !lastSrc) return null;
  if (lastSrc === lastPkgJson) return null; // same commit changed both
  if (!isAncestor(lastPkgJson, lastSrc)) return null; // package.json moved last
  return {
    name,
    pkg,
    version,
    lastSrcCommit: lastSrc,
    lastPkgJsonCommit: lastPkgJson,
  };
}

/**
 * Modules excluded from the @celilo/e2e netapps shipment:
 *   - celilo-registry: bundles the bun-compiled registry server
 *     binaries (~76 MB packed). Not used by typical consumer e2e
 *     tests; including it would bloat the npm tarball past the SSL
 *     transport's reliable window.
 *   - archive: not a real module dir.
 */
const E2E_NETAPP_EXCLUDES = new Set(['archive', 'celilo-registry']);

/**
 * Pre-publish step for @celilo/e2e: package each (non-excluded)
 * module under `<root>/modules/` into `packages/e2e/netapps/`. Replaces
 * whatever was last left there by a local `cele2e build-infra` so
 * the shipped tarball is always built from the current branch, not
 * the publisher's last local development build.
 *
 * Walks the same set of modules `cele2e build-infra` would discover,
 * minus the explicit excludes. Each call invokes the repo's
 * `./celilo` wrapper (the publish runs from REPO_ROOT, so the
 * wrapper is always available).
 */
function rebuildE2eNetapps(repoRoot: string): void {
  const modulesDir = join(repoRoot, 'modules');
  const netappsDir = join(repoRoot, 'packages/e2e/netapps');
  const celiloWrapper = join(repoRoot, 'celilo');

  if (!existsSync(modulesDir)) {
    console.warn(
      `⚠ ${modulesDir} not found — skipping netapp rebuild. The published tarball will reuse whatever's currently in packages/e2e/netapps/.`,
    );
    return;
  }
  if (!existsSync(celiloWrapper)) {
    console.warn(
      `⚠ ${celiloWrapper} not found — skipping netapp rebuild. Same staleness risk as above.`,
    );
    return;
  }

  console.log('Rebuilding packages/e2e/netapps/ from infra/modules/...');

  // Clean stale entries (anything we don't re-package in this run
  // would otherwise hang around from prior `cele2e build-infra`
  // invocations — including potentially renamed-then-renamed-again
  // modules with stale .netapp leftovers).
  for (const existing of readdirSync(netappsDir).filter((f) => f.endsWith('.netapp'))) {
    try {
      unlinkSync(join(netappsDir, existing));
    } catch {
      // Best effort — bun publish's tarball read still works if the
      // file is present.
    }
  }

  const moduleDirs = readdirSync(modulesDir).filter((name) => {
    if (E2E_NETAPP_EXCLUDES.has(name)) return false;
    const dir = join(modulesDir, name);
    try {
      return statSync(dir).isDirectory() && existsSync(join(dir, 'manifest.yml'));
    } catch {
      return false;
    }
  });

  let okCount = 0;
  const failures: Array<{ name: string; stderr: string }> = [];
  for (const name of moduleDirs) {
    const moduleDir = join(modulesDir, name);
    const out = join(netappsDir, `${name}.netapp`);
    const r = spawnSync(celiloWrapper, ['package', moduleDir, '--output', out], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf-8',
    });
    if (r.status === 0) {
      okCount++;
    } else {
      failures.push({ name, stderr: (r.stderr ?? '').trim() || `exit ${r.status}` });
    }
  }

  if (failures.length > 0) {
    console.error(`✗ Failed to package ${failures.length} module(s):`);
    for (const f of failures) {
      console.error(`  ${f.name}: ${f.stderr}`);
    }
    console.error(
      'Aborting publish — shipping with missing netapps would silently break consumer e2e tests.',
    );
    process.exit(1);
  }

  console.log(
    `Refreshed ${okCount} netapp(s) in packages/e2e/netapps/ (excluded: ${[...E2E_NETAPP_EXCLUDES].join(', ')}).\n`,
  );
}

/**
 * Pre-publish step for @celilo/e2e: stage `.celilo-website-cache/` and
 * `.npm-registry-cache/` inside packages/e2e/ so the tarball ships with
 * everything `Dockerfile.celilo-website-sim` and `Dockerfile.npm-registry-sim`
 * need to COPY at docker-build time.
 *
 * In the monorepo, `cele2e build-infra` regenerates both caches on the
 * fly from `modules/celilo-website/site/` (built via astro) and a
 * `bun pm pack` of each `@celilo/*` workspace package. Those sources
 * aren't reachable from an npm-installed consumer (lunacycle), so
 * without this hook the consumer's `cele2e build-infra` fails at
 * Dockerfile.celilo-website-sim's `COPY .celilo-website-cache ...`
 * with "not found".
 *
 * Aborts publish on any failure — shipping a tarball whose docker
 * images can't build would silently waste 30 seconds on every
 * consumer's first run.
 */
function stageE2ePublishCaches(repoRoot: string): void {
  const websiteSrc = join(repoRoot, 'modules', 'celilo-website', 'site');
  const e2eDir = join(repoRoot, 'packages', 'e2e');
  const websiteCache = join(e2eDir, '.celilo-website-cache');
  const npmCache = join(e2eDir, '.npm-registry-cache');
  const packScript = join(e2eDir, 'scripts', 'pack-celilo-packages.ts');

  if (!existsSync(websiteSrc)) {
    console.error(`✗ ${websiteSrc} not found — cannot stage .celilo-website-cache.`);
    process.exit(1);
  }
  if (!existsSync(packScript)) {
    console.error(`✗ ${packScript} not found — cannot stage .npm-registry-cache.`);
    process.exit(1);
  }

  console.log('Staging .celilo-website-cache/ from modules/celilo-website/site/...');
  const installResult = spawnSync('bun', ['install'], { cwd: websiteSrc, stdio: 'pipe' });
  if (installResult.status !== 0) {
    console.error('✗ bun install for celilo-website failed:');
    console.error(installResult.stderr?.toString());
    process.exit(1);
  }
  const buildResult = spawnSync('bun', ['run', 'build'], { cwd: websiteSrc, stdio: 'pipe' });
  if (buildResult.status !== 0) {
    console.error('✗ bun run build for celilo-website failed:');
    console.error(buildResult.stderr?.toString());
    process.exit(1);
  }
  rmSync(websiteCache, { recursive: true, force: true });
  mkdirSync(websiteCache, { recursive: true });
  cpSync(join(websiteSrc, 'dist'), websiteCache, { recursive: true });
  console.log(`✓ Staged .celilo-website-cache/ (from ${relative(repoRoot, websiteSrc)}/dist/)\n`);

  console.log('Staging .npm-registry-cache/ from @celilo/* workspace tarballs...');
  const packResult = spawnSync('bun', ['run', packScript], { cwd: repoRoot, stdio: 'pipe' });
  if (packResult.status !== 0) {
    console.error('✗ pack-celilo-packages.ts failed:');
    console.error(packResult.stderr?.toString());
    process.exit(1);
  }
  const packed = existsSync(npmCache)
    ? readdirSync(npmCache).filter((f) => f.endsWith('.tgz'))
    : [];
  console.log(`✓ Staged .npm-registry-cache/ with ${packed.length} workspace tarball(s)\n`);
}

function prompt(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((res) =>
    rl.question(question, (a) => {
      rl.close();
      res(a);
    }),
  );
}

/**
 * `-y` / `--yes` auto-confirms every prompt. Useful for CI and for
 * `bun run publish -y` after the operator has already eyeballed the
 * plan once. Doesn't bypass the dirty-tree check or the stale-version
 * safeguard — those are real gates, not just confirmations.
 */
const autoYes = process.argv.includes('-y') || process.argv.includes('--yes');

async function confirm(question: string): Promise<boolean> {
  if (autoYes) {
    process.stdout.write(`${question}y  (auto-confirmed via -y)\n`);
    return true;
  }
  const reply = await prompt(question);
  return /^[Yy]$/.test(reply.trim());
}

// ─── Preflight ─────────────────────────────────────────────────────

interface ModuleStaleIssue {
  moduleDir: string;
  lastSrcCommit: string;
  lastManifestCommit: string;
}

interface PreflightReport {
  dirty: boolean;
  dirtyOutput: string;
  workspaceStale: StalenessIssue[];
  moduleStale: ModuleStaleIssue[];
}

/**
 * List every publishable module under modules/ (matches the set
 * runModulePublishPhase walks). Excludes archive/ (operator-confirmed:
 * not publishable) and any dir lacking a manifest.yml.
 */
function listModuleDirs(): string[] {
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
 * Run every precondition that can fail a publish, accumulating all
 * issues into a single report. Used both by --dry-run (report-only) and
 * by the normal publish flow (where it's the gate before any side
 * effects run).
 *
 * Replaces the old "abort-on-first-failure per phase" pattern that made
 * fresh releases require N round-trips when N modules drifted.
 */
function runPreflight(): PreflightReport {
  const dirtyOutput = execSync('git status --porcelain', { encoding: 'utf-8' }).trim();

  const workspaceStale: StalenessIssue[] = [];
  for (const pkg of PACKAGES) {
    const issue = checkStaleVersion(pkg);
    if (issue) workspaceStale.push(issue);
  }

  const moduleStale: ModuleStaleIssue[] = [];
  for (const dir of listModuleDirs()) {
    const issue = checkModuleStale(dir);
    if (issue) {
      moduleStale.push({
        moduleDir: issue.moduleDir,
        lastSrcCommit: issue.lastSrcCommit,
        lastManifestCommit: issue.lastManifestCommit,
      });
    }
  }

  return {
    dirty: dirtyOutput.length > 0,
    dirtyOutput,
    workspaceStale,
    moduleStale,
  };
}

/**
 * Print a human-readable preflight report. Returns true if any issue is
 * blocking (i.e. publish would fail without --allow-stale).
 */
function printPreflightReport(report: PreflightReport): boolean {
  let anyIssue = false;

  if (report.dirty) {
    anyIssue = true;
    console.error('\n✗ Working tree has uncommitted changes:\n');
    console.error(execSync('git status --short', { encoding: 'utf-8' }));
    console.error('  fix: commit or stash, then re-run.');
  }

  if (report.workspaceStale.length > 0) {
    anyIssue = true;
    console.error('\n✗ Stale-version drift on workspace packages:\n');
    for (const i of report.workspaceStale) {
      console.error(`  ${i.name}@${i.version} is on npm, but commits touching ${i.pkg} landed`);
      console.error(`  after the last ${i.pkg}/package.json change.`);
      console.error(`    src commit:        ${i.lastSrcCommit.slice(0, 12)}`);
      console.error(`    package.json commit: ${i.lastPkgJsonCommit.slice(0, 12)}`);
      console.error(`    fix: bump ${i.pkg}/package.json#version, commit, re-run.`);
      console.error();
    }
  }

  if (report.moduleStale.length > 0) {
    anyIssue = true;
    console.error('\n✗ Stale-manifest drift on celilo modules:\n');
    for (const i of report.moduleStale) {
      const rel = relative(REPO_ROOT, i.moduleDir);
      console.error(`  ${rel}: src committed after manifest.yml`);
      console.error(`    src commit:          ${i.lastSrcCommit.slice(0, 12)}`);
      console.error(`    manifest.yml commit: ${i.lastManifestCommit.slice(0, 12)}`);
    }
    console.error(
      '    fix: bump manifest.yml#version (semver change), or run\n' +
        '         `bun run publish --release-touch` to auto-touch all drifted\n' +
        "         manifests with today's date (release-only — auto-revision\n" +
        '         picks the next +N).',
    );
    console.error();
  }

  if (!anyIssue) {
    console.log('✓ Preflight clean: no dirty tree, no stale workspace versions, no stale modules.');
  } else {
    console.error('Pass --allow-stale to publish anyway (the prior versions stay on npm).');
  }

  return anyIssue;
}

/**
 * Append (or refresh) a `# released: <ISO timestamp>` trailing comment on
 * the given manifest.yml. Always produces a fresh diff (timestamps are
 * unique per second), so the resulting commit always advances past any
 * source commit on the same day — this is the property the drift check
 * relies on (the date-only form did not satisfy this for same-day
 * back-to-back releases).
 *
 * Doesn't change manifest.yml#version. Auto-revision on the publish side
 * picks the next +N, so this is the right move for release-only bumps.
 */
function touchManifestRelease(manifestPath: string): void {
  // ISO 8601 to seconds — small enough for humans to read, unique enough
  // that two touches a few seconds apart produce different content.
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const original = readFileSync(manifestPath, 'utf-8');
  const lines = original.split('\n');
  const cleaned: string[] = [];
  for (const line of lines) {
    if (line.match(/^#\s*released:/)) continue; // strip prior marker
    cleaned.push(line);
  }
  // Drop trailing blank lines so the marker sits flush with content.
  while (cleaned.length > 0 && cleaned[cleaned.length - 1].trim() === '') {
    cleaned.pop();
  }
  cleaned.push(`# released: ${now}`);
  cleaned.push(''); // single trailing newline
  writeFileSync(manifestPath, cleaned.join('\n'));
}

/**
 * Apply --release-touch: rewrite every drifted manifest.yml with today's
 * release marker. Doesn't commit — operator reviews `git diff` and
 * commits explicitly so the touch lands as a documented release event,
 * not as a silent script side-effect.
 */
function applyReleaseTouch(issues: ModuleStaleIssue[]): void {
  if (issues.length === 0) {
    console.log('No module drift to touch — nothing to do.');
    return;
  }
  console.log(`\nTouching ${issues.length} drifted manifest(s):`);
  for (const i of issues) {
    const manifestPath = join(i.moduleDir, 'manifest.yml');
    touchManifestRelease(manifestPath);
    console.log(`  ✎ ${relative(REPO_ROOT, manifestPath)}`);
  }
  console.log('\nReview with `git diff modules/`, commit, then re-run `bun run publish`.');
}

// ─── Phase 1: Publish ──────────────────────────────────────────────

interface PublishResult {
  published: Array<{ name: string; version: string }>;
  skipped: string[];
}

async function runPublishPhase(allowStale: boolean): Promise<PublishResult> {
  const report = runPreflight();
  const blocking =
    report.dirty || report.workspaceStale.length > 0 || report.moduleStale.length > 0;

  if (blocking && !allowStale) {
    // Auto-cascade for the common case: only modules drifted. Offer to
    // touch + commit + continue in one step rather than making the
    // operator hand-loop through --release-touch / git commit / re-run.
    const onlyModuleDrift =
      !report.dirty && report.workspaceStale.length === 0 && report.moduleStale.length > 0;

    if (onlyModuleDrift) {
      printPreflightReport(report);
      const proceed = await confirm(
        '\nAuto-touch the drifted manifests, commit, and continue with publish? [y/N] ',
      );
      if (!proceed) {
        console.log(
          '\nAborted. Run `bun run publish --release-touch` to touch without publishing.',
        );
        process.exit(1);
      }
      applyReleaseTouch(report.moduleStale);
      const manifestPaths = report.moduleStale.map((i) => join(i.moduleDir, 'manifest.yml'));
      const stageResult = spawnSync('git', ['add', '--', ...manifestPaths], {
        cwd: REPO_ROOT,
        stdio: 'inherit',
      });
      if (stageResult.status !== 0) {
        console.error('git add failed; resolve manually and re-run.');
        process.exit(stageResult.status ?? 1);
      }
      const commitMessage = `modules: release-touch drifted manifests (${report.moduleStale
        .map((i) => relative(REPO_ROOT, i.moduleDir).replace('modules/', ''))
        .join(', ')})`;
      const commitResult = spawnSync('git', ['commit', '-m', commitMessage], {
        cwd: REPO_ROOT,
        stdio: 'inherit',
      });
      if (commitResult.status !== 0) {
        console.error('git commit failed; resolve manually and re-run.');
        process.exit(commitResult.status ?? 1);
      }

      // Defensive re-check — if something else drifted in the meantime
      // (concurrent edit, our touch logic missed an edge case), fail
      // loudly rather than publish on top of unknown state.
      const after = runPreflight();
      if (after.dirty || after.workspaceStale.length > 0 || after.moduleStale.length > 0) {
        console.error('\n✗ Preflight still has issues after auto-touch:');
        printPreflightReport(after);
        process.exit(1);
      }
      console.log(
        `\n✓ Touched and committed ${report.moduleStale.length} manifest(s). Continuing with publish.\n`,
      );
    } else {
      // Workspace drift or dirty tree — operator must fix. We don't
      // auto-bump workspace versions because patch-vs-minor-vs-major
      // is a judgment call.
      printPreflightReport(report);
      process.exit(1);
    }
  } else if (blocking && allowStale) {
    console.warn('\n⚠ Preflight issues detected; publishing anyway (--allow-stale):');
    printPreflightReport(report);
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
  // Snapshot ALL workspace package versions up front so each per-pkg
  // workspace:^ rewrite uses the same version map the operator just
  // confirmed in the plan. Earlier publishes in the loop don't shift
  // the map underfoot.
  const workspaceVersions = buildWorkspaceVersionMap();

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

    // Per-package pre-publish hook. @celilo/e2e ships a registry-server
    // bundle inside its tarball so Dockerfile.registry's COPY resolves
    // when cele2e is npm-installed (no monorepo siblings reachable).
    // Refresh the bundle from the canonical source before bun publish.
    //
    // Also: rebuild the netapps/ directory fresh from the current
    // infra/modules/. The pre-shipped netapps are what npm consumers
    // (lunacycle and similar) bake into their management image at
    // `cele2e build-infra` time — without them, `celilo module import
    // <name>` from inside the test container has nothing to fetch.
    // Without this rebuild, whatever the publisher's last local
    // `cele2e build-infra` run produced gets shipped, which can be
    // stale or even from a different infra branch.
    if (pkg === 'packages/e2e') {
      const { ensureRegistryServerBundle } = await import('../packages/e2e/src/registry-bundle.ts');
      ensureRegistryServerBundle(join(REPO_ROOT, 'packages/e2e'));
      console.log(
        'Refreshed packages/e2e/registry-server/ bundle from packages/registry-server.\n',
      );

      rebuildE2eNetapps(REPO_ROOT);
      stageE2ePublishCaches(REPO_ROOT);
    }

    // Rewrite `workspace:^` deps to explicit `^X.Y.Z` BEFORE bun publish
    // sees the file. bun publish's own rewrite has been unreliable
    // (real bug: cli@0.3.0/0.3.1/0.3.2 all published with
    // `event-bus: ^0.1.0` regardless of event-bus's actual version).
    // We do it ourselves and verify after.
    const { original: pkgJsonOriginal, rewrites: workspaceRewrites } = rewriteWorkspaceDeps(
      pkg,
      workspaceVersions,
    );
    if (workspaceRewrites.length > 0) {
      console.log('Rewrote workspace:^ deps to explicit versions:');
      for (const r of workspaceRewrites) {
        console.log(`  ${r.bucket}.${r.depName}: ${r.oldSpec} → ${r.newSpec}`);
      }
      console.log();
    }

    // Belt-and-suspenders: refuse to publish if any @celilo/* dep
    // (after workspace-rewrite) doesn't exist on npm. We publish in dep
    // order, so this should be a no-op — but it catches operator typos
    // and any external `bun publish` invocation that bypasses the
    // ordered loop.
    const checkResult = spawnSync('bun', [join(REPO_ROOT, 'scripts/check-publishable.ts'), pkg], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
    if (checkResult.status !== 0) {
      restorePackageJson(pkg, pkgJsonOriginal);
      console.error(
        `✗ Refusing to publish ${name}@${version} — see check-publishable output above.`,
      );
      process.exit(1);
    }

    let publishStatus: number | null = null;
    let publishError: unknown = null;
    try {
      spawnSync('bun', ['publish', '--dry-run', '--access', 'public'], {
        cwd: pkg,
        stdio: 'inherit',
      });

      if (!(await confirm(`\nPublish ${name}@${version} for real? [y/N] `))) {
        console.log('Skipped.');
        skipped.push(`${name}@${version} (manual skip)`);
        // Restore happens in finally regardless.
        continue;
      }

      const r = spawnSync('bun', ['publish', '--access', 'public'], {
        cwd: pkg,
        stdio: 'inherit',
      });
      publishStatus = r.status;
    } catch (err) {
      publishError = err;
    } finally {
      // ALWAYS restore the source package.json so workspace:^ stays in
      // git. Even on publish failure or operator skip.
      restorePackageJson(pkg, pkgJsonOriginal);
    }

    if (publishError) throw publishError;

    if (publishStatus !== 0) {
      // npm view can be transiently stale (cache, replication delay) so
      // isPublished above might have returned false for a version that
      // actually exists. Recheck once before declaring failure — if the
      // version IS on npm, treat as "already published" and continue
      // rather than wedging the whole publish run.
      if (isPublished(name, version)) {
        console.log(
          `\n→ ${name}@${version} reports already-published on recheck (initial isPublished hit a stale npm view). Skipping.`,
        );
        skipped.push(`${name}@${version} (already published — detected on retry)`);
        continue;
      }
      console.error(`✗ Publish failed for ${name}@${version}`);
      process.exit(publishStatus ?? 1);
    }

    // Post-publish verify: ask npm what's actually on the published
    // package.json. If any workspace dep didn't get rewritten as
    // expected, fail loudly. Catches bun-publish-rewrite regressions
    // (and anything else that silently drops our pre-publish edit).
    if (workspaceRewrites.length > 0) {
      await verifyPublishedDeps(name, version, workspaceRewrites);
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
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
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

/**
 * Look up the npm-latest version of every package we manage. Runs
 * regardless of whether anything was published this session — the
 * goal is to drag consumers up to current head, not just to apply
 * the deltas from this run. If a publish DID happen, npm-latest is
 * the version we just published; if not, it's whatever's already on
 * the registry, and the bump pass is a no-op for already-current
 * consumers.
 */
function fetchLatestVersions(): Map<string, string> {
  const out = new Map<string, string>();
  for (const pkg of PACKAGES) {
    const { name } = readPkg(pkg);
    if (!name) continue;
    const r = spawnSync('npm', ['view', name, 'version'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf-8',
    });
    if (r.status !== 0) {
      console.log(`  (skipping ${name} — npm view returned ${r.status})`);
      continue;
    }
    const version = r.stdout.trim();
    if (version) out.set(name, version);
  }
  return out;
}

function runBumpPhase(): void {
  const latestMap = fetchLatestVersions();
  if (latestMap.size === 0) {
    console.log('\nCould not resolve any package versions from npm — skipping bump pass.');
    return;
  }

  const externalPaths = readExternalProjectPaths();
  const roots = [
    join(REPO_ROOT, 'modules'),
    join(REPO_ROOT, 'apps'),
    join(REPO_ROOT, 'packages'),
    ...externalPaths,
  ].filter((p) => existsSync(p));

  console.log('\n──────────────────────────────────────────────');
  console.log(' Bumping consumer pins to current npm-latest');
  console.log('──────────────────────────────────────────────');
  console.log(`Latest: ${[...latestMap.entries()].map(([n, v]) => `${n}@${v}`).join(', ')}`);
  console.log('Searching:');
  for (const r of roots) console.log(`  ${r}`);
  console.log();

  let changedCount = 0;
  for (const root of roots) {
    for (const pkgPath of findPackageJsons(root)) {
      const { changed, updates } = bumpFile(pkgPath, latestMap);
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
    console.log('All consumer pins already at npm-latest. Nothing to do.');
  } else {
    console.log(`\nUpdated ${changedCount} package.json file(s).`);
    console.log('Review with `git diff` (and in external project paths) before committing.');
    console.log('A `bun install` may be needed in each touched project to refresh its lockfile.');
  }
}

// ─── Phase 4: Publish modules to the celilo registry ────────────────

/**
 * Glob the modules/ tree and publish each via `celilo module publish`.
 *
 * Token resolution is delegated to `module publish` itself — flag → env var
 * → celilo-registry module's `publish_tokens` secret. We invoke the local
 * source of the CLI (not the bun-global install) so the script always uses
 * the just-built code from this repo.
 *
 * If the registry is unreachable or the publish errors, this phase crashes
 * the whole run by design (per ops convention — we expected to publish, a
 * silent skip would mask drift). Operator can re-run after fixing the
 * registry.
 *
 * `--allow-stale` is forwarded through when set on the parent script —
 * intended for the first-run recovery case where modules drifted past
 * their manifest.yml commits before the stale-check existed.
 */
function runModulePublishPhase(): void {
  const modulesRoot = join(REPO_ROOT, 'modules');
  if (!existsSync(modulesRoot)) {
    console.log('\nNo modules/ directory at repo root — skipping module-publish phase.');
    return;
  }

  // List every dir under modules/ that has a manifest.yml. Exclude `archive/`
  // explicitly (operator-confirmed: it's not a publishable module).
  const moduleDirs: string[] = [];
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
    moduleDirs.push(dir);
  }

  if (moduleDirs.length === 0) {
    console.log('\nNo modules with manifest.yml found — skipping module-publish phase.');
    return;
  }

  console.log('\n──────────────────────────────────────────────');
  console.log(' Publishing modules to celilo registry');
  console.log('──────────────────────────────────────────────');
  for (const d of moduleDirs) console.log(`  ${relative(REPO_ROOT, d)}`);
  console.log();

  const cliEntry = join(REPO_ROOT, 'apps', 'celilo', 'src', 'cli', 'index.ts');
  const args = ['run', cliEntry, 'module', 'publish', ...moduleDirs];
  if (process.argv.includes('--allow-stale')) args.push('--allow-stale');

  const r = spawnSync('bun', args, { cwd: REPO_ROOT, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`\n✗ Module publish failed (exit ${r.status}). Aborting.`);
    process.exit(r.status ?? 1);
  }
}

// ─── Phase 3: Update bun's global install ──────────────────────────

/**
 * Read the installed version of `<name>` from bun's global node_modules.
 * Returns null if the package isn't installed there (or its package.json
 * is unreadable/malformed — we'd rather warn loudly later than crash here).
 */
function readGlobalInstalledVersion(name: string): string | null {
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
 * If the user has any of our managed packages installed globally
 * (`bun install -g`), refresh them. Bun's global install lives at
 * `~/.bun/install/global/package.json`; running `bun update -g <name>`
 * re-resolves and reinstalls to npm-latest.
 *
 * For packages we JUST published this run, use `bun add -g <name>@<version>`
 * to force-pin to the exact just-published version. `bun update -g` would
 * also do this in most cases — but if the operator's global has a
 * narrower constraint than the new version satisfies (e.g. you publish
 * a major version), `bun update -g` would silently no-op, while
 * `bun add -g <name>@<version>` rewrites the constraint and upgrades.
 *
 * Reads the installed version before/after each upgrade and prints the
 * actual delta — so you can SEE whether your global cele2e/celilo
 * binary is the one that came out of this publish. If the post-upgrade
 * version doesn't match what we just published, fail loudly with the
 * remediation command. This is the signal `cele2e build-infra` was
 * missing when stale-global problems silently wasted 30 seconds.
 *
 * Runs every invocation (not just when something was published this
 * session): the global install is also prone to drifting against
 * managed packages we didn't publish this run, since `bun update -g`
 * is a separate ritual nobody remembers.
 */
function runGlobalUpdatePhase(justPublished: Array<{ name: string; version: string }>): void {
  const globalPkgPath = join(process.env.HOME ?? '', '.bun', 'install', 'global', 'package.json');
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
    console.log(
      `\nCould not parse ${globalPkgPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
    console.log('Skipping global update pass — fix the file and re-run if needed.');
    return;
  }

  // Find the intersection of "what's installed globally" and "packages
  // we manage". We only auto-update our own packages — the global
  // install might have unrelated deps the operator wants left alone.
  const ourNames = new Set(PACKAGES.map((p) => readPkg(p).name).filter((n): n is string => !!n));
  const toUpdate = Object.keys(globalPkg.dependencies ?? {}).filter((n) => ourNames.has(n));
  if (toUpdate.length === 0) {
    console.log('\nNo managed packages installed globally — skipping global update.');
    return;
  }

  // Map name → just-published version, for force-pin + post-verify.
  const publishedMap = new Map(justPublished.map((p) => [p.name, p.version] as const));

  console.log('\n──────────────────────────────────────────────');
  console.log(' Updating bun global install');
  console.log('──────────────────────────────────────────────');

  const mismatches: Array<{ name: string; expected: string; actual: string | null }> = [];

  for (const name of toUpdate) {
    const before = readGlobalInstalledVersion(name);
    const expected = publishedMap.get(name);

    // For just-published packages, force-pin via `bun add -g <name>@<version>`
    // so we end up on the exact version we just shipped — independent of
    // any narrower constraint the operator's global pkg.json may have
    // had. For un-published managed deps, just refresh against npm latest.
    const cmd = expected ? ['add', '-g', `${name}@${expected}`] : ['update', '-g', name];

    const r = spawnSync('bun', cmd, { stdio: 'pipe', encoding: 'utf-8' });
    const after = readGlobalInstalledVersion(name);

    const delta =
      before === after ? `unchanged at ${after ?? '?'}` : `${before ?? '?'} → ${after ?? '?'}`;

    if (r.status !== 0) {
      console.log(`✗ ${name}: ${delta}`);
      console.log(`  bun ${cmd.join(' ')} failed (exit ${r.status})`);
      if (r.stderr) console.log(`  ${r.stderr.trim().split('\n').join('\n  ')}`);
      if (expected && after !== expected) {
        mismatches.push({ name, expected, actual: after });
      }
      continue;
    }

    if (expected && after !== expected) {
      // Loud: this is exactly the silent-stale-global case we're trying
      // to surface. The exit-0 above means bun didn't error, but the
      // global ended up on the wrong version anyway.
      console.log(`⚠ ${name}: ${delta} (expected ${expected})`);
      mismatches.push({ name, expected, actual: after });
    } else {
      console.log(`✓ ${name}: ${delta}`);
    }
  }

  if (mismatches.length > 0) {
    console.log('\n✗ Global install ended up on the wrong version for some packages:');
    for (const m of mismatches) {
      console.log(`    ${m.name}: have ${m.actual ?? '(missing)'}, expected ${m.expected}`);
      console.log(`    fix:  bun add -g ${m.name}@${m.expected}`);
    }
    console.log(
      '\n  Until this is resolved, your global cele2e/celilo binary is NOT the one this publish just shipped.',
    );
    process.exit(1);
  }
}

// ─── Main ───────────────────────────────────────────────────────────

const allowStale = process.argv.includes('--allow-stale');
const dryRun = process.argv.includes('--dry-run') || process.argv.includes('-n');
const releaseTouch = process.argv.includes('--release-touch');

if (dryRun) {
  // Report-only mode: no side effects, no publishing. Exits non-zero if
  // any issue is blocking (so CI can gate on it).
  const report = runPreflight();
  const anyIssue = printPreflightReport(report);
  process.exit(anyIssue ? 1 : 0);
}

if (releaseTouch) {
  // Auto-fix the release-only-drift case (the manifest.yml hasn't changed
  // even though source files have). Doesn't proceed to publish — operator
  // reviews `git diff`, commits, then re-runs.
  const report = runPreflight();
  if (report.dirty) {
    console.error(
      '✗ Working tree is dirty — refusing to touch manifests on top of uncommitted work.',
    );
    console.error('  Commit or stash first, then re-run --release-touch.\n');
    console.error(execSync('git status --short', { encoding: 'utf-8' }));
    process.exit(1);
  }
  if (report.workspaceStale.length > 0) {
    console.error(
      "✗ Workspace package(s) need real version bumps — these can't be release-touched:",
    );
    for (const i of report.workspaceStale) {
      console.error(`    ${i.name}@${i.version}  (bump ${i.pkg}/package.json)`);
    }
    console.error(
      '\n  Bump those manually, commit, then re-run --release-touch (or just `bun run publish`).',
    );
    process.exit(1);
  }
  applyReleaseTouch(report.moduleStale);
  process.exit(0);
}

const result = await runPublishPhase(allowStale);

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

runBumpPhase();
runGlobalUpdatePhase(result.published);
runModulePublishPhase();
