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
 * The contract is "does npm match main?", so that is what we ask. Publishing is
 * no longer a race you have to win by dispatching inside a gap between merges.
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type WorkspacePackage, publishableSet, readWorkspace } from './workspace-graph';

const REPO_ROOT = resolve(import.meta.dir, '..');

export interface ReleaseState {
  shouldPublish: boolean;
  shouldVersion: boolean;
  /** Packages whose workspace version is absent from the registry. */
  stranded: string[];
  pendingChangesets: number;
}

/**
 * The whole fix, and deliberately trivial: two independent questions, two
 * independent answers. Pure so it can be tested without a network or a
 * checkout — the old logic was untestable inline YAML, which is a large part
 * of why it was never watched to fail.
 */
export function decideReleaseState(stranded: string[], pendingChangesets: number): ReleaseState {
  return {
    shouldPublish: stranded.length > 0,
    shouldVersion: pendingChangesets > 0,
    stranded,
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

/**
 * The version the fleet should be DELIVERED, read here and nowhere else.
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
 * Pinning it here makes the delivery version a decision, taken once against an
 * unmutated tree, rather than a re-read of state that something upstream is
 * allowed to change underneath.
 */
function deliveryVersion(): string {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'apps/celilo/package.json'), 'utf-8')) as {
    version?: string;
  };
  if (!pkg.version) throw new Error('apps/celilo/package.json has no version');
  return pkg.version;
}

function main(): void {
  const pkgs = publishableSet(readWorkspace(REPO_ROOT));
  const stranded = findStranded(pkgs);
  const state = decideReleaseState(stranded, countPendingChangesets(join(REPO_ROOT, '.changeset')));
  const deliverVersion = deliveryVersion();

  if (state.stranded.length > 0) {
    process.stdout.write(`unpublished in main (${state.stranded.length}): will PUBLISH\n`);
    for (const s of state.stranded) process.stdout.write(`  ${s}\n`);
  } else {
    process.stdout.write('npm matches main — nothing to publish\n');
  }
  process.stdout.write(
    state.pendingChangesets > 0
      ? `pending changesets (${state.pendingChangesets}): will open/update the version PR\n`
      : 'no pending changesets — no version PR needed\n',
  );

  process.stdout.write(`delivery version pinned at ${deliverVersion} (before any tree mutation)\n`);

  const out = process.env.GITHUB_OUTPUT;
  if (out) {
    appendFileSync(out, `should_publish=${state.shouldPublish}\n`);
    appendFileSync(out, `should_version=${state.shouldVersion}\n`);
    appendFileSync(out, `deliver_version=${deliverVersion}\n`);
  }
}

if (import.meta.main) main();
