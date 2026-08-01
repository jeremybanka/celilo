/**
 * A gate that could not fail (celilo#519).
 *
 * The repo root had no `biome.json` and no `@biomejs/biome` dependency, so
 * `bunx biome` at the root resolved the *unrelated* npm package `biome@0.3.3`
 * — "a simple way to manage environment variables", last published in 2016 —
 * downloaded it, ran it, and exited 0 on every input. A developer who lints
 * from the root reads a clean repo; CI then fails on formatting they were
 * told they didn't have. That happened, on 2026-08-01, to an agent working
 * this very audit.
 *
 * It is also a supply-chain exposure: an abandoned, unowned package name was
 * being fetched and executed on every root `bunx biome`.
 *
 * This test is the break-it-and-watch check for the fix. It doesn't assert
 * that a dependency is *declared* — that's the presence-not-function shape
 * this audit is about. It hands the root-resolved biome a file that is
 * definitely broken and requires it to say so.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');

// Formatting *and* lint violations, so either half of `biome check` going
// missing turns this red.
const DEFINITELY_BROKEN =
  'const  x   =    {a:1,b:2}\nexport const y = x\nexport function f(){let z=1;return z}\n';

let workDir: string;
let brokenFile: string;

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'celilo-biome-gate-'));
  brokenFile = join(workDir, 'broken.ts');
  writeFileSync(brokenFile, DEFINITELY_BROKEN);
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

// Deliberately NOT asserted here: that `bunx biome --version` prints a 1.x
// banner. That assertion was written first, and when the fix was reverted to
// mutation-check this file, it stayed green while the real defect was present
// — a presence check that could not fail, in the gate for an audit about
// gates that cannot fail. Only the two behavioural assertions below went red,
// so only they are kept.
describe('biome invoked from the repo root is the real biome', () => {
  test('it exits non-zero on a file with obvious format and lint errors', () => {
    const proc = Bun.spawnSync(['bunx', 'biome', 'check', brokenFile], { cwd: REPO_ROOT });
    expect(proc.exitCode).not.toBe(0);
  });

  test('and exits zero on the same file once formatted and fixed', () => {
    const cleanFile = join(workDir, 'clean.ts');
    writeFileSync(cleanFile, DEFINITELY_BROKEN);
    Bun.spawnSync(['bunx', 'biome', 'check', '--write', cleanFile], { cwd: REPO_ROOT });
    const proc = Bun.spawnSync(['bunx', 'biome', 'check', cleanFile], { cwd: REPO_ROOT });
    expect(proc.exitCode).toBe(0);
  });
});
