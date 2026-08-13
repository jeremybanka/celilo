#!/usr/bin/env bun
/**
 * Decide what release.yml should DO on this dispatch.
 *
 * The two things a release run can do are INDEPENDENT, and the old logic
 * forced them into an either/or:
 *
 *   - a workspace version exists in main that npm lacks  -> PUBLISH
 *   - a non-empty changeset exists on disk               -> OPEN/UPDATE VERSION PR
 *
 * Both are routinely true at once on an active repo, and the old step asked
 * only "are there pending changesets?" — a PROXY for "is there anything to
 * publish?". So a merged version bump plus any newly-merged changeset meant the
 * run took version-PR mode and published NOTHING, while reporting success.
 * That is how @celilo/cli 0.16.0, @celilo/e2e 0.10.3 and
 * @celilo/mcp-dev-server 0.2.3 all sat merged-but-unpublished with nothing red.
 *
 * Publishing is no longer a race you have to win by dispatching inside a gap
 * between merges.
 *
 * "Does npm match main?" was the fix for that, and was ITSELF still a proxy.
 * celilo publishes to TWO surfaces — npm and the celilo module registry — and
 * `should_publish` gates a single step that ships both. Asking only about npm
 * made a module-only change unpublishable in principle: `modules/*` are not npm
 * workspace members, so no module at any version could make `stranded`
 * non-empty. The step was skipped and the run reported success (celilo#649) —
 * the same merged-but-unpublished outcome as before, and permanent rather than
 * a race, since no dispatch timing could make it fire.
 *
 * So the question asked here is the actual contract: does EVERY published
 * surface match main?
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { DEFAULT_REGISTRY } from '../apps/celilo/src/registry/client';
import { type WorkspacePackage, publishableSet, readWorkspace } from './workspace-graph';

const REPO_ROOT = resolve(import.meta.dir, '..');

export interface ReleaseState {
  shouldPublish: boolean;
  shouldVersion: boolean;
  /** npm packages whose workspace version is absent from the registry. */
  stranded: string[];
  /** Modules whose manifest version is absent from the celilo registry. */
  strandedModules: string[];
  pendingChangesets: number;
}

/**
 * Two independent questions, two independent answers — now across BOTH
 * published surfaces.
 *
 * `shouldPublish` gates one workflow step that ships npm packages AND modules,
 * so asking only about npm made a module-only change unpublishable in
 * principle: `modules/*` are not npm workspace members, so no module at any
 * version could make `stranded` non-empty, `should_publish` stayed false, and
 * the step was skipped while the run reported success (celilo#649).
 *
 * That is #543/#544 one surface over. The contract was never "does npm match
 * main" — that was itself a proxy. It is "does every published surface match
 * main", and there are two.
 *
 * Pure so it can be tested without a network or a checkout.
 */
export function decideReleaseState(
  stranded: string[],
  strandedModules: string[],
  pendingChangesets: number,
): ReleaseState {
  return {
    shouldPublish: stranded.length > 0 || strandedModules.length > 0,
    shouldVersion: pendingChangesets > 0,
    stranded,
    strandedModules,
    pendingChangesets,
  };
}

/**
 * Count changesets that actually release something. An empty changeset
 * (`bunx changeset --empty`) has an empty frontmatter block and deliberately
 * releases nothing — changeset-check requires every PR to carry one, so
 * CI/docs-only PRs ship empties. Counting files rather than frontmatter treats
 * those as real work (#370/#371 -> #372).
 */
export function countPendingChangesets(changesetDir: string): number {
  if (!existsSync(changesetDir)) return 0;
  let n = 0;
  for (const f of readdirSync(changesetDir)) {
    if (!f.endsWith('.md') || f === 'README.md') continue;
    const m = readFileSync(join(changesetDir, f), 'utf-8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (m?.[1]?.trim()) n++;
  }
  return n;
}

/** Is this exact version on the registry? Empty stdout / non-zero = no. */
function isVersionPublished(name: string, version: string): boolean {
  const r = spawnSync('npm', ['view', `${name}@${version}`, 'version'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf-8',
  });
  return r.status === 0 && (r.stdout ?? '').trim().length > 0;
}

/** Workspace packages whose current version is not yet on npm. */
export function findStranded(
  pkgs: WorkspacePackage[],
  isPublished: (name: string, version: string) => boolean = isVersionPublished,
): string[] {
  return pkgs.filter((p) => !isPublished(p.name, p.version)).map((p) => `${p.name}@${p.version}`);
}

/** A module as `main` declares it: registry name + the version to ship. */
export interface ModuleRelease {
  name: string;
  version: string;
}

/**
 * Every module `main` would publish, read from `modules/<id>/manifest.yml`.
 * Mirrors `publishableSet` for the npm half: a directory without a manifest is
 * not a module, and `archive/` is explicitly not publishable.
 */
export function listPublishableModules(modulesRoot: string): ModuleRelease[] {
  if (!existsSync(modulesRoot)) return [];
  const out: ModuleRelease[] = [];
  for (const dir of readdirSync(modulesRoot)) {
    if (dir === 'archive') continue;
    const manifestPath = join(modulesRoot, dir, 'manifest.yml');
    if (!existsSync(manifestPath)) continue;
    const manifest = parseYaml(readFileSync(manifestPath, 'utf-8')) as {
      id?: string;
      version?: string;
    };
    if (!manifest?.id || !manifest?.version) continue;
    out.push({ name: manifest.id, version: manifest.version });
  }
  return out;
}

/**
 * Strip the registry's auto-assigned build revision.
 *
 * A manifest declares `0.2.0`; the registry stores `0.2.0+1`, `0.2.0+2`, … as
 * the packager re-cuts the same content version. Comparing the raw strings
 * would report every published module as stranded forever, which would make
 * every release run publish everything — the opposite failure to celilo#649 and
 * just as wrong.
 */
export function baseVersion(vers: string): string {
  return vers.split('+')[0] ?? vers;
}

/** Ask the celilo registry's sparse index which versions of a module exist. */
async function fetchModuleIndex(name: string): Promise<string[]> {
  const base = (process.env.CELILO_REGISTRY_URL ?? DEFAULT_REGISTRY).replace(/\/+$/, '');
  // Sparse-index layout mirrors registry/client.ts's sparseIndexPath().
  const path =
    name.length === 1
      ? `${base}/index/1/${name}`
      : name.length === 2
        ? `${base}/index/2/${name}`
        : name.length === 3
          ? `${base}/index/3/${name.slice(0, 2)}/${name}`
          : `${base}/index/${name.slice(0, 2)}/${name.slice(2, 4)}/${name}`;

  const resp = await fetch(path, { signal: AbortSignal.timeout(15_000) });
  if (resp.status === 404) return [];
  if (!resp.ok) throw new Error(`Registry index error for ${name}: HTTP ${resp.status}`);
  return (await resp.text())
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { vers: string; yanked?: boolean })
    .filter((e) => !e.yanked)
    .map((e) => e.vers);
}

/**
 * Modules whose manifest version is absent from the celilo registry.
 *
 * A registry lookup that ERRORS must not be read as "published" — that would
 * silently skip the publish on any transient network fault, which is the exact
 * class of quiet non-delivery celilo#649 is about. So failures propagate and
 * fail the release run loudly instead.
 */
export async function findStrandedModules(
  modules: ModuleRelease[],
  fetchIndex: (name: string) => Promise<string[]> = fetchModuleIndex,
): Promise<string[]> {
  const out: string[] = [];
  for (const m of modules) {
    const published = await fetchIndex(m.name);
    const has = published.some((v) => baseVersion(v) === baseVersion(m.version));
    if (!has) out.push(`${m.name}@${m.version}`);
  }
  return out;
}

/**
 * The @celilo/cli version `main` currently carries, read here and nowhere else.
 *
 * This step is the last point in a release run at which apps/celilo/package.json
 * still reflects what is actually on `main`. The version-PR step that may follow
 * runs `changeset version`, which REWRITES that file in the working tree — so
 * any later step that re-reads it sees a version that exists only on the
 * unmerged changeset-release branch.
 *
 * That happened: a run bumped the tree to 0.16.2, and the delivery steps then
 * built, published and tagged a .deb for 0.16.2 while npm had only 0.16.1. The
 * postinst runs `bun add @celilo/cli@<version>`, so the artifact was installable
 * nowhere; installing it would have left dpkg in `iF` on celilo-mgr. The run
 * reported success.
 *
 * Pinning it here captures main's version against an unmutated tree, rather
 * than leaving it a re-read of state something upstream is allowed to change.
 *
 * This is NOT, on its own, the version the fleet is delivered — it was, and
 * that was celilo#681. Once the two release modes were decoupled, a run that
 * both versions and publishes ships the BUMPED versions to npm (the publish
 * step runs after `changeset version`), so pinning main's version here shipped
 * the fleet one release behind on every such run. scripts/delivery-version.ts
 * takes this as one of its two inputs and decides after the publish.
 */
function versionOnMain(): string {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'apps/celilo/package.json'), 'utf-8')) as {
    version?: string;
  };
  if (!pkg.version) throw new Error('apps/celilo/package.json has no version');
  return pkg.version;
}

async function main(): Promise<void> {
  const pkgs = publishableSet(readWorkspace(REPO_ROOT));
  const stranded = findStranded(pkgs);
  const strandedModules = await findStrandedModules(
    listPublishableModules(join(REPO_ROOT, 'modules')),
  );
  const state = decideReleaseState(
    stranded,
    strandedModules,
    countPendingChangesets(join(REPO_ROOT, '.changeset')),
  );
  const mainVersion = versionOnMain();

  if (state.stranded.length > 0) {
    process.stdout.write(`unpublished on npm (${state.stranded.length}): will PUBLISH\n`);
    for (const s of state.stranded) process.stdout.write(`  ${s}\n`);
  } else {
    process.stdout.write('npm matches main — nothing to publish there\n');
  }

  if (state.strandedModules.length > 0) {
    process.stdout.write(
      `unpublished in the celilo registry (${state.strandedModules.length}): will PUBLISH\n`,
    );
    for (const s of state.strandedModules) process.stdout.write(`  ${s}\n`);
  } else {
    process.stdout.write('celilo registry matches main — no modules to publish\n');
  }
  process.stdout.write(
    state.pendingChangesets > 0
      ? `pending changesets (${state.pendingChangesets}): will open/update the version PR\n`
      : 'no pending changesets — no version PR needed\n',
  );

  process.stdout.write(`main carries ${mainVersion} (pinned before any tree mutation)\n`);

  const out = process.env.GITHUB_OUTPUT;
  if (out) {
    appendFileSync(out, `should_publish=${state.shouldPublish}\n`);
    appendFileSync(out, `stranded_modules=${state.strandedModules.length}\n`);
    appendFileSync(out, `should_version=${state.shouldVersion}\n`);
    appendFileSync(out, `main_version=${mainVersion}\n`);
  }
}

if (import.meta.main) await main();
