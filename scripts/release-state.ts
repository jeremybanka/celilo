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
import { existsSync, readFileSync, readdirSync } from 'node:fs';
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

function main(): void {
  const pkgs = publishableSet(readWorkspace(REPO_ROOT));
  const stranded = findStranded(pkgs);
  const state = decideReleaseState(stranded, countPendingChangesets(join(REPO_ROOT, '.changeset')));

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

  const out = process.env.GITHUB_OUTPUT;
  if (out) {
    const { appendFileSync } = require('node:fs') as typeof import('node:fs');
    appendFileSync(out, `should_publish=${state.shouldPublish}\n`);
    appendFileSync(out, `should_version=${state.shouldVersion}\n`);
  }
}

if (import.meta.main) main();
