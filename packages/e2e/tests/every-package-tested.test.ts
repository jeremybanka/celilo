/**
 * The rot killer for test coverage itself.
 *
 * The root `test` script now runs `bun run --filter '@celilo/*' test`, so any
 * @celilo/* package with a `test` script is picked up automatically. The hole
 * that leaves is a package that HAS tests but no `test` script — bun's filter
 * silently skips it and nothing anywhere goes red. That is exactly how
 * @celilo/mcp-dev-server's suite rotted to 10-pass/2-fail unnoticed, and how
 * @celilo/capabilities' 110 tests were never run in CI at all.
 *
 * That was not enough. This gate only walked apps/* and packages/*, so a test
 * file living OUTSIDE any workspace package was invisible to it — and
 * `--filter '@celilo/*'` cannot reach such a file either, because it is not in a
 * package at all. `scripts/release-state.test.ts` sat in exactly that blind spot:
 * eight tests, including the mutation-proven gate for the release decoupling,
 * never once executed in CI. Written by the same hand that wrote this gate, in
 * the fix for another instance of this very class.
 *
 * So the second test below covers the top-level directories that are not
 * packages. If you add a directory of tests outside apps/ and packages/, add it
 * to TESTED_TOP_LEVEL_DIRS *and* make the root test script run it — the gate
 * checks the script actually names the directory, not merely that tests exist.
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');

function hasTestFile(dir: string): boolean {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    if (e.isDirectory()) {
      if (hasTestFile(join(dir, e.name))) return true;
    } else if (e.name.endsWith('.test.ts')) return true;
  }
  return false;
}

describe('every workspace package with tests declares a test script', () => {
  test('no @celilo/* package has *.test.ts files but no `test` script', () => {
    const untested: string[] = [];
    for (const group of ['apps', 'packages']) {
      for (const name of readdirSync(join(REPO_ROOT, group))) {
        const dir = join(REPO_ROOT, group, name);
        if (!existsSync(join(dir, 'package.json'))) continue;
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as {
          name: string;
          scripts?: Record<string, string>;
        };
        if (!pkg.name.startsWith('@celilo/')) continue;
        if (!pkg.scripts?.test && hasTestFile(dir)) untested.push(pkg.name);
      }
    }
    expect(untested).toEqual([]);
  });
});

/**
 * Top-level directories that are NOT workspace packages but do contain tests.
 * `bun run --filter '@celilo/*' test` cannot reach these — the root script has
 * to name them explicitly.
 */
const TESTED_TOP_LEVEL_DIRS = ['scripts'];

/**
 * Directories whose tests are deliberately run by a DIFFERENT runner, so the
 * root `bun test` script must NOT name them.
 *
 * `e2e/` holds the cele2e suites — they need Docker, take minutes each, and are
 * driven by `cele2e run` (see .forgejo/workflows/cele2e-nightly.yml and
 * cele2e-targeted.yml). Pulling them into `bun test` would hang unit CI.
 *
 * This list is the honest half of the gate: "nothing runs these" and "something
 * else runs these" are different states, and collapsing them would either make
 * the gate cry wolf or teach people to silence it.
 */
const RUN_BY_ANOTHER_RUNNER = ['e2e'];

describe('tests outside any workspace package still run', () => {
  test('every non-package dir holding tests is named in the root test script', () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf-8')) as {
      scripts?: Record<string, string>;
    };

    const unreachable: string[] = [];
    for (const dir of readdirSync(REPO_ROOT, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      if (['apps', 'packages', 'modules', 'node_modules'].includes(dir.name)) continue;
      if (dir.name.startsWith('.')) continue;
      if (!hasTestFile(join(REPO_ROOT, dir.name))) continue;
      if (RUN_BY_ANOTHER_RUNNER.includes(dir.name)) continue;

      // It holds tests. Both the allowlist and the actual script must name it —
      // the allowlist alone would be a declaration, and a declaration is what
      // this whole file exists to distrust.
      if (!TESTED_TOP_LEVEL_DIRS.includes(dir.name)) {
        unreachable.push(`${dir.name}: has tests, not in TESTED_TOP_LEVEL_DIRS`);
        continue;
      }
      for (const script of ['test', 'test:unit']) {
        const body = pkg.scripts?.[script] ?? '';
        if (!body.includes(`${dir.name}/`)) {
          unreachable.push(`${dir.name}: has tests, but root "${script}" never runs them`);
        }
      }
    }

    expect(unreachable).toEqual([]);
  });
});
