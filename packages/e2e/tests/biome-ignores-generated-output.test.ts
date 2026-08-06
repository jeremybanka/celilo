/**
 * biome must not format files it did not author.
 *
 * biome 1.x's `vcs.useIgnoreFile` reads the ROOT `.gitignore` and nothing else
 * — every nested `.gitignore` in this repo is invisible to it. So a generator
 * whose output is declared in, say, `packages/e2e/.gitignore` is ignored by git
 * and checked by biome, and `bunx biome check .` reports errors in build
 * artifacts nobody wrote. CI never sees them (CI never runs `cele2e
 * build-infra`), so the noise lands only on developers, which is the worst
 * place for it: it trains people to skim past biome output.
 *
 * The fix is an exclusion in the root `biome.json`, not a reformat — the
 * generator runs again and wins. This test keeps that list honest by deriving
 * the requirement from the nested `.gitignore` files themselves: add a
 * generated directory there tomorrow and this goes red naming the path.
 *
 * It asks biome, rather than re-implementing its glob matching. Note that
 * `biome check <path>` on an explicitly-named file checks it regardless of the
 * ignore config — the only way to observe what is actually excluded is the
 * whole-repo `biome check .` that CI runs, so that is what runs here.
 *
 * Scope: this covers the gitignored half of the class. Tracked generator
 * output (`package.json`, `apps/celilo/drizzle/`, `.claude/settings.local.json`)
 * has no ignore file to derive from; those are listed in `biome.json` with the
 * generator named, and `biome check .` in CI is their gate.
 */

import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');

// The extensions biome 1.x actually parses. A `.gitignore` entry for anything
// else (*.db, *.netapp, docker-compose.yml, *.zone) is not biome's problem.
const BIOME_EXTENSIONS = /\.(m|c)?(t|j)sx?$|\.jsonc?$|\.css$/;

// Formatting *and* lint violations, so a probe that biome checks is impossible
// to miss in the output.
const DEFINITELY_BROKEN = 'const  x={a:1,b:2}\n';

function gitLines(...args: string[]): string[] {
  const proc = Bun.spawnSync(['git', ...args], { cwd: REPO_ROOT });
  return proc.stdout.toString().split('\n').filter(Boolean);
}

/**
 * A repo-relative path that biome would check if — and only if — it is not
 * excluded, for each generated path a nested `.gitignore` declares.
 */
function probePathsFromNestedGitignores(): string[] {
  const probes: string[] = [];

  for (const ignoreFile of gitLines('ls-files', '--', '*.gitignore')) {
    if (ignoreFile === '.gitignore') continue; // biome reads this one already
    const base = dirname(ignoreFile);

    for (const line of readFileSync(join(REPO_ROOT, ignoreFile), 'utf8').split('\n')) {
      const pattern = line.trim();
      if (!pattern || pattern.startsWith('#') || pattern.startsWith('!')) continue;
      if (pattern.includes('node_modules')) continue; // excluded by biome.json outright
      const rel = pattern.replace(/^\//, '');

      if (pattern.endsWith('/')) {
        probes.push(posix.join(base, rel, 'probe.ts'));
      } else if (!rel.includes('*') && BIOME_EXTENSIONS.test(rel)) {
        probes.push(posix.join(base, rel));
      }
    }
  }
  return [...new Set(probes)];
}

/**
 * The highest ancestor of `path` that does not exist yet — i.e. the topmost
 * thing `mkdirSync(..., {recursive: true})` is about to create, and so the
 * thing cleanup has to remove. Removing only the probe FILE leaves the
 * directories behind in everyone's working tree after every `bun test`.
 */
function topmostMissingAncestor(relPath: string): string {
  let candidate = relPath;
  for (let dir = dirname(relPath); dir !== '.' && dir !== ''; dir = dirname(dir)) {
    if (existsSync(join(REPO_ROOT, dir))) break;
    candidate = dir;
  }
  return candidate;
}

const created: string[] = [];

afterAll(() => {
  for (const path of created) rmSync(join(REPO_ROOT, path), { recursive: true, force: true });
});

test('biome ignores every generated path declared in a nested .gitignore', () => {
  const probes = probePathsFromNestedGitignores();
  expect(probes.length).toBeGreaterThan(0); // an empty sweep is not a pass

  for (const probe of probes) {
    const abs = join(REPO_ROOT, probe);
    if (existsSync(abs)) continue; // the real artifact is here; it probes itself
    created.push(topmostMissingAncestor(probe)); // before mkdir, while it is still missing
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, DEFINITELY_BROKEN);
  }

  // `--max-diagnostics` because biome stops printing after 20 by default, and
  // this sweep plants more probes than that — the cap silently truncated the
  // first version of this test into reporting a third of what it found.
  const proc = Bun.spawnSync(['bunx', 'biome', 'check', '--max-diagnostics=1000', '.'], {
    cwd: REPO_ROOT,
  });
  const output = proc.stdout.toString() + proc.stderr.toString();

  const checked = probes.filter((p) => output.includes(p));
  expect(
    checked,
    `biome checks generated output; exclude these in biome.json:\n${checked.join('\n')}`,
  ).toEqual([]);
  // A whole-repo `biome check` is ~1s here and was 5s+ on the CI runner, which
  // is over bun's default per-test timeout — `packages/e2e` runs `bun test`
  // with no `--timeout`, unlike the packages that pass one.
}, 120_000);
