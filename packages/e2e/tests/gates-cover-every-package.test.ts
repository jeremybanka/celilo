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
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
 * Directories whose TypeScript is deliberately NOT in the tsc sweep, each with
 * the gate that DOES own it. An exception has to be named here to be allowed,
 * so "we forgot" and "we decided" cannot look the same.
 */
const NOT_IN_THE_SWEEP: Record<string, string> = {
  // Must be checked against the npm-published @celilo/* copies they bundle and
  // run on the fleet, not against workspace source — so scripts/check-modules.sh
  // installs each module's own deps first and checks it in place.
  'modules/*/scripts': 'scripts/check-modules.sh',
  // An Astro app: `astro:content` is a virtual module that only exists after
  // `astro sync`, so a plain tsc project cannot resolve it. `astro build` is
  // its gate — the same reason `**/*.astro` is excluded from biome.
  'modules/celilo-website/site': 'astro build',
};

function isExcused(pkg: string): boolean {
  return pkg in NOT_IN_THE_SWEEP || /^modules\/[^/]+\/scripts$/.test(pkg);
}

function git(...args: string[]): string[] {
  const proc = Bun.spawnSync(['git', ...args], { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' });
  return proc.stdout.toString().split('\n').filter(Boolean);
}

/**
 * Every tracked directory with a package.json that ships at least one tracked
 * .ts/.tsx file — discovered, NOT a hardcoded `apps/` + `packages/` list.
 *
 * The list form was itself the bug this file guards against: it silently
 * excused ~15 `modules/<id>/e2e` suites, none of which any gate typechecked,
 * and it would have excused a brand-new top-level directory entirely.
 *
 * Tracked files only, deliberately: a PR's files are always tracked, and
 * including untracked ones would turn every scratch directory on a developer's
 * box into a red local gate.
 */
function packagesShippingCode(): string[] {
  const tsFiles = git('ls-files', '--', '*.ts', '*.tsx').filter(
    (f) => !f.includes('node_modules/'),
  );
  const out: string[] = [];
  for (const pkgJson of git('ls-files', '--', '*/package.json', 'package.json')) {
    if (pkgJson.includes('node_modules/')) continue;
    const dir = pkgJson.slice(0, pkgJson.lastIndexOf('/'));
    if (dir === pkgJson) continue; // the repo-root package.json ships nothing
    if (!tsFiles.some((f) => f.startsWith(`${dir}/`))) continue;
    out.push(dir);
  }
  return out.sort();
}

/**
 * The set of files the sweep's tsc projects actually READ, straight from the
 * compiler (`--listFilesOnly`) rather than inferred from `include` globs. This
 * is the behavioural half: a project can name a directory in `include` and
 * still compile none of it.
 */
function filesTheSweepReads(): Set<string> {
  const configs = git(
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    '*tsconfig*.json',
  ).filter((c) => !/^modules\/[^/]+\/scripts\//.test(c) && !c.endsWith('.base.json'));

  const read = new Set<string>();
  for (const config of configs) {
    const proc = Bun.spawnSync(
      ['bun', 'node_modules/typescript/bin/tsc', '--noEmit', '--listFilesOnly', '-p', config],
      { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' },
    );
    for (const line of proc.stdout.toString().split('\n')) {
      if (!line.startsWith(`${REPO_ROOT}/`)) continue;
      read.add(line.slice(REPO_ROOT.length + 1));
    }
  }
  return read;
}

describe('the typecheck gate covers every package that ships code', () => {
  // The compiler is asked what it actually read. `packages/cli-display` and
  // `packages/core` shipped to npm for months with no tsconfig, and every
  // `modules/<id>/e2e` suite was unchecked by anything — all of them would have
  // passed a check that only asked whether a config file mentions a directory.
  test(
    'tsc actually reads a file from every package that ships code',
    () => {
      const read = filesTheSweepReads();
      const uncovered = packagesShippingCode()
        .filter((pkg) => !isExcused(pkg))
        .filter((pkg) => ![...read].some((f) => f.startsWith(`${pkg}/`)));
      expect(uncovered).toEqual([]);
    },
    SWEEP_TIMEOUT_MS,
  );

  test('every excused directory names the gate that owns it instead', () => {
    for (const [dir, owner] of Object.entries(NOT_IN_THE_SWEEP)) {
      expect(owner.length).toBeGreaterThan(0);
      if (dir.includes('*')) continue;
      expect(existsSync(join(REPO_ROOT, dir))).toBe(true);
    }
    // The one non-glob excuse must still be checked by SOMETHING that exists.
    expect(existsSync(join(REPO_ROOT, 'scripts', 'check-modules.sh'))).toBe(true);
  });

  test(
    'the sweep runs clean over every project it finds',
    () => {
      const proc = Bun.spawnSync(['bash', 'scripts/check-typecheck.sh'], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      });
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
    // Same whole-repo subprocess as the typecheck sweep above, so same budget.
    // These three ran on bun's 5s default and went red on a loaded runner
    // (celilo#660 CI) — a timing flake in the gate that guards the gates.
    test(
      `a broken file under ${subtree} fails the repo-wide lint`,
      () => {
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
      },
      SWEEP_TIMEOUT_MS,
    );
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
