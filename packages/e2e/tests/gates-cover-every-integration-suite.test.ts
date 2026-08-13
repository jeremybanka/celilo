/**
 * Every suite under `apps/celilo/test-integration/` must be RUN by some
 * workflow (celilo#703).
 *
 * None of them were. CI's `validate` job runs `bun run test:unit`, and for
 * `@celilo/cli` that is `bun test --timeout 60000 src/` — `test-integration/`
 * was never named by any of the eight workflows. So every gate placed there was
 * false confidence (Rule 7.3), including two that other documents lean on:
 * `cli/headless-drivable.test.ts` (cited by CLAUDE.md and design decision D7 as
 * what keeps the CLI headlessly drivable) and `completion/coverage.test.ts`
 * (CLAUDE.md's "100% command coverage" for tab completion). Neither had ever
 * been able to fail a PR. It cost real correctness: a `module remove` guard
 * regression passed every unit test — their fixture defaults `deployed: true` —
 * and was caught only by `module/status-and-remove.test.ts`, run by hand.
 *
 * This is the sibling of `gates-cover-every-package.test.ts`. That one asks
 * whether the lint/typecheck gates LOOK at every package; this one asks whether
 * the test gates RUN every suite. Same failure shape: a green check that means
 * nothing because the thing it would have caught was never in scope.
 *
 * Both directions are checked, because both fail silently:
 *
 *   1. Every test file is reached by some workflow. Otherwise a new suite lands
 *      unrun and looks covered.
 *   2. Every `test-integration/...` path a workflow names resolves to at least
 *      one test file. `bun test` exits 1 when NO path matches, but exits 0 when
 *      a bogus path sits alongside a good one — verified: `bun test
 *      test-integration/alerting test-integration/nope` exits 0. So a typo in
 *      the gate's own argument list silently drops a whole directory while the
 *      step stays green. That is exactly the bug this file exists to prevent,
 *      one level up.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
const SUITE_ROOT = 'apps/celilo/test-integration';
const WORKFLOW_DIR = join(REPO_ROOT, '.forgejo', 'workflows');

/**
 * Suites deliberately kept OFF the every-PR gate, each naming the workflow that
 * runs them instead and why. An entry has to be added here to be allowed, so
 * "we forgot" and "we decided" cannot look the same — the same device as
 * `NOT_IN_THE_SWEEP` in `gates-cover-every-package.test.ts`.
 *
 * Without this list the gate is too weak to matter: `integration-nightly.yml`
 * sweeps `test-integration/` wholesale, so ANY directory quietly dropped from
 * ci.yml still counts as "run by some workflow" and the check stays green. That
 * is precisely the failure celilo#703 warns about — enable the suites, find
 * them slow, disable them again, and leave the tree looking covered.
 */
const NIGHTLY_ONLY: Record<string, string> = {
  // 182s for six tests — as much as the other 42 files combined — and its hooks
  // were seen timing out under full-suite load. On the PR gate it would be the
  // flake that gets the whole step switched off.
  'apps/celilo/test-integration/slow': 'integration-nightly.yml',
};

function git(...args: string[]): string[] {
  const proc = Bun.spawnSync(['git', ...args], { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' });
  return proc.stdout.toString().split('\n').filter(Boolean);
}

/** Every integration test file, repo-relative. Tracked files only — a PR's are. */
function integrationTestFiles(): string[] {
  return git('ls-files', '--', `${SUITE_ROOT}/**/*.test.ts`).sort();
}

/**
 * Every `test-integration/...` path any workflow names, repo-relative.
 *
 * Prose is stripped first, because only an invocation is coverage:
 *
 *   - comment lines — a directory named in a comment is documentation;
 *   - `name:` lines — a STEP TITLE is documentation too, and this is not
 *     hypothetical. The first draft of ci.yml's step was titled "Integration
 *     tests (apps/celilo/test-integration, minus slow/)", and that title alone
 *     satisfied this gate for the entire tree, `slow/` included — which the
 *     step does not run. The gate passed while being wrong, in exactly the way
 *     it exists to prevent. Scanning only what a runner executes is the fix.
 *
 * Workflow steps `cd apps/celilo` before invoking `bun test`, so both the bare
 * and the repo-relative spelling are normalized.
 */
function pathsNamedByWorkflows(): { path: string; workflow: string }[] {
  const named: { path: string; workflow: string }[] = [];
  for (const file of readdirSync(WORKFLOW_DIR).filter((f) => f.endsWith('.yml'))) {
    const body = readFileSync(join(WORKFLOW_DIR, file), 'utf8')
      .split('\n')
      .filter((line) => {
        const trimmed = line.trimStart();
        return !trimmed.startsWith('#') && !/^-?\s*name:/.test(trimmed);
      })
      .join('\n');
    for (const match of body.matchAll(/(?:apps\/celilo\/)?test-integration[\w./-]*/g)) {
      const bare = match[0].replace(/^apps\/celilo\//, '').replace(/\/$/, '');
      named.push({ path: `apps/celilo/${bare}`, workflow: file });
    }
  }
  return named;
}

/** The test files a named path covers: itself if a file, everything beneath if a directory. */
function filesUnder(namedPath: string, allFiles: string[]): string[] {
  if (namedPath.endsWith('.test.ts')) return allFiles.filter((f) => f === namedPath);
  return allFiles.filter((f) => f.startsWith(`${namedPath}/`));
}

describe('CI runs every integration suite', () => {
  test('every test-integration file is named by some workflow', () => {
    const allFiles = integrationTestFiles();
    // A guard on the guard: if the glob stops matching, everything below passes
    // vacuously and the gate quietly stops gating.
    expect(allFiles.length).toBeGreaterThan(0);

    const covered = new Set(
      pathsNamedByWorkflows().flatMap(({ path }) => filesUnder(path, allFiles)),
    );
    const unrun = allFiles.filter((f) => !covered.has(f));
    expect(unrun).toEqual([]);
  });

  test('every path a workflow names actually resolves to tests', () => {
    const allFiles = integrationTestFiles();
    const dead = pathsNamedByWorkflows()
      .filter(({ path }) => filesUnder(path, allFiles).length === 0)
      .map(({ path, workflow }) => `${workflow}: ${path}`);
    expect(dead).toEqual([]);
  });

  test('every suite gates every PR unless it is excused by name', () => {
    const allFiles = integrationTestFiles();
    const onPrGate = new Set(
      pathsNamedByWorkflows()
        .filter(({ workflow }) => workflow === 'ci.yml')
        .flatMap(({ path }) => filesUnder(path, allFiles)),
    );
    const excused = (f: string) => Object.keys(NIGHTLY_ONLY).some((dir) => f.startsWith(`${dir}/`));

    const missing = allFiles.filter((f) => !onPrGate.has(f) && !excused(f));
    expect(missing).toEqual([]);
  });

  test('every excused suite exists and is really run by the workflow it names', () => {
    const allFiles = integrationTestFiles();
    for (const [dir, workflow] of Object.entries(NIGHTLY_ONLY)) {
      // An excuse for a directory that no longer exists is stale bookkeeping
      // that would silently excuse nothing — or worse, a typo excusing a live
      // suite by accident.
      expect(filesUnder(dir, allFiles).length).toBeGreaterThan(0);

      const covered = pathsNamedByWorkflows()
        .filter((named) => named.workflow === workflow)
        .flatMap(({ path }) => filesUnder(path, allFiles));
      expect(filesUnder(dir, allFiles).filter((f) => !covered.includes(f))).toEqual([]);
    }
  });

  test('the suites CLAUDE.md leans on run on every PR, not a nightly', () => {
    // Named individually as well as covered by the rule above: CLAUDE.md and
    // design decision D7 both cite these two by name as live gates, so the day
    // someone excuses one, the failure should say which promise broke.
    const allFiles = integrationTestFiles();
    const onPrGate = new Set(
      pathsNamedByWorkflows()
        .filter(({ workflow }) => workflow === 'ci.yml')
        .flatMap(({ path }) => filesUnder(path, allFiles)),
    );
    expect([...onPrGate]).toContain('apps/celilo/test-integration/cli/headless-drivable.test.ts');
    expect([...onPrGate]).toContain('apps/celilo/test-integration/completion/coverage.test.ts');
  });
});
