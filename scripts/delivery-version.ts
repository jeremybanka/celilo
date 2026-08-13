#!/usr/bin/env bun
/**
 * Decide which version the FLEET is delivered — the .deb, the apt upload and
 * the Forgejo release tag — and refuse to deliver one that cannot work.
 *
 * The contract is not "the pre-bump version" and not "the post-bump version".
 * It is: **the version the .deb delivers must be resolvable on npm by the time
 * the postinst runs.** The postinst does `bun add @celilo/cli@<version>`; a
 * version npm has never seen leaves dpkg in `iF` on celilo-mgr.
 *
 * Both ways of getting that wrong have shipped, and both runs went green:
 *
 *   - Re-reading apps/celilo/package.json after `changeset version` mutated it
 *     built a .deb for 0.16.2 while npm had 0.16.1 — a version that existed
 *     only on the unmerged changeset-release/main branch. That is why
 *     release-state.ts pins `main_version` against an unmutated tree, and why
 *     the workflow's comment blocks say NOT to re-read package.json.
 *
 *   - That pin then became wrong in the other direction the moment the two
 *     release modes were decoupled (a run may now version AND publish).
 *     `changeset version` runs BEFORE the publish step, so the publish ships
 *     the MUTATED tree's versions. Run 2360 (2026-08-12) published
 *     @celilo/cli@0.22.0 and then built, uploaded and tagged 0.21.0 — the
 *     fleet structurally one release behind npm on every such run (celilo#681).
 *
 * The value that satisfies the invariant in both shapes is simply: whatever
 * this run PUT on npm.
 *
 *   published this run -> the tree version, which is exactly what the publish
 *                         step shipped (it ran after `changeset version`)
 *   published nothing  -> main's version, pinned before any mutation and
 *                         already on npm; the tag guard then skips the
 *                         delivery steps as already-released
 *
 * Selecting is half the job. `assertDeliverable` is the recurrence gate: it
 * fails the run rather than shipping an artifact nobody can install.
 */

import { appendFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');
const CLI_PACKAGE = '@celilo/cli';

/**
 * Which version the delivery steps should key on.
 *
 * `publishedThisRun` is the workflow's own `should_publish`, the same value
 * that gates the publish step — so it answers "did the publish step run?"
 * without depending on step-outcome semantics.
 */
export function selectDeliveryVersion(
  mainVersion: string,
  treeVersion: string,
  publishedThisRun: boolean,
): string {
  return publishedThisRun ? treeVersion : mainVersion;
}

export interface DeliveryContext {
  /** Did this run publish to npm? Then its artifacts must agree with the tree. */
  publishedThisRun: boolean;
  /** Version in the top `## x.y.z` heading of apps/celilo/CHANGELOG.md. */
  changelogVersion: string;
  isPublished: (name: string, version: string) => boolean;
}

/**
 * THE GATE. Two independent ways a delivery goes wrong, both seen green:
 *
 *   1. The version is not on npm — the .deb's postinst cannot resolve it.
 *      Catches the 0.16.2 shape.
 *
 *   2. The version disagrees with the CHANGELOG entry that the release body is
 *      generated from. Catches the run-2360 shape, where npm-presence alone
 *      proves nothing: 0.21.0 WAS on npm, it just was not what this run
 *      published, and the release was tagged v0.21.0 with 0.22.0's notes.
 *      Only checked when this run published, because a version-only run
 *      legitimately leaves the CHANGELOG ahead of what it delivers.
 */
export function assertDeliverable(version: string, ctx: DeliveryContext): void {
  if (ctx.publishedThisRun && version !== ctx.changelogVersion) {
    throw new Error(
      `delivering ${version} but this run published ${ctx.changelogVersion} (top CHANGELOG entry, which is also the release-notes body). The .deb and the release tag would ship a different version than npm got.`,
    );
  }
  if (!ctx.isPublished(CLI_PACKAGE, version)) {
    throw new Error(
      `${CLI_PACKAGE}@${version} is not on npm. The .deb postinst runs ` +
        `\`bun add ${CLI_PACKAGE}@${version}\` and would leave dpkg in \`iF\` on the fleet.`,
    );
  }
}

/** Version in the first `## x.y.z` heading. `# @celilo/cli` is the title, not an entry. */
export function topChangelogVersion(changelog: string): string {
  const m = changelog.match(/^##\s+(\d[^\s]*)\s*$/m);
  if (!m?.[1]) throw new Error('apps/celilo/CHANGELOG.md has no `## <version>` entry');
  return m[1];
}

function readJsonVersion(path: string): string {
  const pkg = JSON.parse(readFileSync(path, 'utf-8')) as { version?: string };
  if (!pkg.version) throw new Error(`${path} has no version`);
  return pkg.version;
}

/**
 * npm's registry is read-after-write consistent for `npm view` in practice, but
 * this runs seconds after `bun publish` and a 404 here fails a release that
 * actually succeeded.
 * ponytail: fixed retry; move to exponential backoff if a real lag shows up.
 */
function isVersionPublished(name: string, version: string): boolean {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const r = Bun.spawnSync(['npm', 'view', `${name}@${version}`, 'version'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (r.exitCode === 0 && r.stdout.toString().trim().length > 0) return true;
    if (attempt < 5) Bun.sleepSync(5_000);
  }
  return false;
}

async function main(): Promise<void> {
  const mainVersion = process.env.CELILO_MAIN_VERSION;
  if (!mainVersion) throw new Error('CELILO_MAIN_VERSION is required (release-state main_version)');
  const publishedThisRun = process.env.CELILO_PUBLISHED === 'true';

  const treeVersion = readJsonVersion(join(REPO_ROOT, 'apps/celilo/package.json'));
  const changelogVersion = topChangelogVersion(
    readFileSync(join(REPO_ROOT, 'apps/celilo/CHANGELOG.md'), 'utf-8'),
  );

  const version = selectDeliveryVersion(mainVersion, treeVersion, publishedThisRun);
  process.stdout.write(
    `delivery version ${version} ` +
      `(main ${mainVersion}, tree ${treeVersion}, published this run: ${publishedThisRun})\n`,
  );

  assertDeliverable(version, {
    publishedThisRun,
    changelogVersion,
    isPublished: isVersionPublished,
  });
  process.stdout.write(`verified ${CLI_PACKAGE}@${version} resolves on npm\n`);

  const out = process.env.GITHUB_OUTPUT;
  if (out) appendFileSync(out, `deliver_version=${version}\n`);
}

if (import.meta.main) await main();
