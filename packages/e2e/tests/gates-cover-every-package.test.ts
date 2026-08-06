/**
 * The lint and typecheck gates must reach every directory that ships code
 * (celilo#582).
 *
 * They did not. CI named two directories by hand —
 * `bunx biome check apps/celilo/src apps/wellspring/src`, and a `cd apps/celilo
 * && tsc` — so `packages/<name>` and `modules/<id>/scripts` were never inspected by
 * either gate. That is the code that actually runs on the fleet, which made it
 * simultaneously the least-checked and the most-deployed part of the repo.
 * `packages/capabilities` had accumulated 17 type errors, every one of its test
 * files silently untypechecked for want of `bun-types`, and the repo carried
 * ~290 lint violations outside the two app directories.
 *
 * This is the sibling of `root-biome-is-real.test.ts` (celilo#519). That one
 * asks "does the gate work?"; this one asks "does the gate LOOK at everything?"
 * — the other half of how a green check can mean nothing. Both answer
 * behaviourally: nothing here asserts that a config file merely mentions a
 * directory, because a config that mentions a directory and a gate that
 * inspects it are different claims, and only the second one is the gate.
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');

/** A file that fails BOTH halves of `biome check` — formatting and lint. */
const DEFINITELY_BROKEN =
  'const  x   =    {a:1,b:2}\nexport const y = x\nexport function f(){let z=1;return z}\n';

/** A file tsc rejects under `strict`. */
const DEFINITELY_MISTYPED = 'export const n: number = "not a number";\n';

/** The sweep runs tsc over ~16 projects; well under the 5-minute per-test cap. */
const SWEEP_TIMEOUT_MS = 180_000;

/**
 * Every workspace directory that ships TypeScript we expect a tsconfig for.
 * `modules/<id>/scripts` are excluded here for the same reason
 * `scripts/check-typecheck.sh` excludes them: `scripts/check-modules.sh` owns
 * them, and checks them against the npm-published `@celilo/*` they bundle.
 */
function packagesShippingCode(): string[] {
  const out: string[] = [];
  for (const group of ['apps', 'packages']) {
    const dir = join(REPO_ROOT, group);
    for (const name of readdirSync(dir)) {
      const pkgDir = join(dir, name);
      if (!existsSync(join(pkgDir, 'package.json'))) continue;
      if (!existsSync(join(pkgDir, 'src'))) continue;
      out.push(`${group}/${name}`);
    }
  }
  return out;
}

describe('the typecheck gate covers every package that ships code', () => {
  // Presence, not behaviour — but the thing being asserted IS presence: a
  // package with no tsconfig is invisible to a sweep that enumerates them, so
  // this is what stops the sweep from being quietly dodged by omission.
  // `packages/cli-display` and `packages/core` both shipped to npm for months
  // with no tsconfig and were never typechecked by anything.
  test('every app and package with a src/ has a tsconfig.json', () => {
    const missing = packagesShippingCode().filter(
      (pkg) => !existsSync(join(REPO_ROOT, pkg, 'tsconfig.json')),
    );
    expect(missing).toEqual([]);
  });

  test(
    'the sweep enumerates them all, and says so',
    () => {
      const proc = Bun.spawnSync(['bash', 'scripts/check-typecheck.sh'], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const out = proc.stdout.toString() + proc.stderr.toString();
      for (const pkg of packagesShippingCode()) {
        expect(out).toContain(`==> ${pkg}`);
      }
      expect(proc.exitCode).toBe(0);
    },
    SWEEP_TIMEOUT_MS,
  );

  // The break-it check. A sweep that runs 16 projects and reports success
  // regardless is the celilo#519 failure again, one layer up.
  test(
    'and it goes red when one of those packages stops typechecking',
    () => {
      const canary = join(REPO_ROOT, 'packages', 'capabilities', 'src', 'gate-canary.ts');
      expect(existsSync(canary)).toBe(false);
      writeFileSync(canary, DEFINITELY_MISTYPED);
      try {
        const proc = Bun.spawnSync(['bash', 'scripts/check-typecheck.sh'], {
          cwd: REPO_ROOT,
          stdout: 'pipe',
          stderr: 'pipe',
        });
        expect(proc.exitCode).not.toBe(0);
        expect(proc.stdout.toString() + proc.stderr.toString()).toContain('packages/capabilities');
      } finally {
        rmSync(canary, { force: true });
      }
    },
    SWEEP_TIMEOUT_MS,
  );
});

describe('the lint gate covers every directory that ships code', () => {
  // `bunx biome check .` is only repo-wide if nothing quietly excludes the
  // interesting subtrees. Plant a broken file in each and require a complaint.
  const subtrees = ['packages/capabilities/src', 'modules/caddy/scripts', 'apps/celilo/src'];

  for (const subtree of subtrees) {
    test(`a broken file under ${subtree} fails the repo-wide lint`, () => {
      const planted = join(REPO_ROOT, subtree, 'zz-gate-canary.ts');
      expect(existsSync(planted)).toBe(false);
      writeFileSync(planted, DEFINITELY_BROKEN);
      try {
        const proc = Bun.spawnSync(['bunx', 'biome', 'check', '.'], {
          cwd: REPO_ROOT,
          stdout: 'pipe',
          stderr: 'pipe',
        });
        expect(proc.exitCode).not.toBe(0);
        expect(proc.stdout.toString() + proc.stderr.toString()).toContain('zz-gate-canary.ts');
      } finally {
        rmSync(planted, { force: true });
      }
    });
  }
});

describe('CI runs the whole-repo gates, not a hand-listed subset', () => {
  // The gates above are only load-bearing if CI invokes them. A hand-listed
  // directory in the workflow is exactly the defect this issue is about, so
  // require the whole-repo invocations by name.
  const ci = readFileSync(join(REPO_ROOT, '.forgejo', 'workflows', 'ci.yml'), 'utf8');

  test('ci.yml lints the whole repo in one invocation', () => {
    expect(ci).toContain('bunx biome check .');
    expect(ci).not.toMatch(/biome check\s+apps\//);
  });

  test('ci.yml typechecks via the sweep, not a per-app cd', () => {
    expect(ci).toContain('scripts/check-typecheck.sh');
  });
});

describe('biome parses this repo', () => {
  // A config error makes `biome check` exit non-zero for a reason that has
  // nothing to do with the code, and a config that cannot parse a tsconfig
  // reports a "parse error" the same way it reports a real finding. Prove the
  // clean run is clean.
  test('a scratch file with no problems passes', () => {
    const workDir = mkdtempSync(join(REPO_ROOT, '.gate-canary-'));
    try {
      const clean = join(workDir, 'clean.ts');
      writeFileSync(clean, DEFINITELY_BROKEN);
      Bun.spawnSync(['bunx', 'biome', 'check', '--write', clean], { cwd: REPO_ROOT });
      const proc = Bun.spawnSync(['bunx', 'biome', 'check', clean], { cwd: REPO_ROOT });
      expect(proc.exitCode).toBe(0);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
