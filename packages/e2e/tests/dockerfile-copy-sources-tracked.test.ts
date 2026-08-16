/**
 * Recurrence gate: every `COPY` source in an e2e Dockerfile must be TRACKED BY
 * GIT, not merely present on disk.
 *
 * The failure this prevents is nasty because it is invisible locally. The repo
 * root `.gitignore` has a blanket `*.key` / `*.pem` credential rule. A sim TLS
 * fixture added under `packages/e2e/config/` matched it, was silently never
 * committed, and every local `cele2e build-infra` kept working — the untracked
 * file was sitting in the author's working tree. CI checks out only committed
 * files, so the Docker build died with:
 *
 *   failed to compute cache key: "/config/cpanel-host/site-tls.key": not found
 *
 * ...in a job whose logs this forge does not expose over its API. Cheap test,
 * expensive bug.
 */

import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const E2E_ROOT = join(import.meta.dir, '..');
const DOCKER_DIR = join(E2E_ROOT, 'docker');

/** Paths git knows about, relative to packages/e2e. */
function trackedPaths(): Set<string> {
  const out = execFileSync('git', ['ls-files'], { cwd: E2E_ROOT, encoding: 'utf-8' });
  return new Set(out.split('\n').filter(Boolean));
}

/**
 * Sources produced at `cele2e build-infra` time rather than committed, so the
 * gate must not flag them: the dot-prefixed staging caches (stageFromPublic,
 * stage-apt-repo, pack-celilo-packages) and `registry-server/`, which build.ts
 * re-bundles from `packages/registry-server` before the docker build (see
 * `src/cli/build.ts:485`). Each is ignored by `packages/e2e/.gitignore` ON
 * PURPOSE — unlike the credential rule in the ROOT .gitignore, which is the
 * trap this test exists to catch.
 */
const BUILD_STAGED_PREFIXES = new Set([
  '.apt-repo-cache',
  '.celilo-website-cache',
  '.npm-registry-cache',
  'netapps',
  'registry-server',
  'terraform-fake',
]);

/**
 * `COPY [--flags] <src>... <dest>` — every argument but the last is a source.
 * Skips `--from=` stage copies (those come from a prior build stage, not the
 * build context) and absolute paths.
 */
function copySources(dockerfile: string): string[] {
  const sources: string[] = [];
  for (const raw of dockerfile.split('\n')) {
    const line = raw.trim();
    if (!line.toUpperCase().startsWith('COPY ')) continue;
    const args = line.slice(5).trim().split(/\s+/);
    if (args.some((a) => a.startsWith('--from='))) continue;
    for (const src of args.slice(0, -1).filter((a) => !a.startsWith('--'))) {
      if (!src.startsWith('/')) sources.push(src);
    }
  }
  return sources;
}

describe('e2e Dockerfile COPY sources are committed', () => {
  const tracked = trackedPaths();
  const dockerfiles = readdirSync(DOCKER_DIR).filter((f) => f.startsWith('Dockerfile.'));

  test('there are Dockerfiles to check', () => {
    expect(dockerfiles.length).toBeGreaterThan(0);
  });

  for (const name of dockerfiles) {
    test(`${name}: every COPY source is tracked by git`, () => {
      const sources = copySources(readFileSync(join(DOCKER_DIR, name), 'utf-8'));
      const missing = sources.filter((src) => {
        const clean = src.replace(/\/$/, '');
        if (BUILD_STAGED_PREFIXES.has(clean.split('/')[0])) return false;
        if (tracked.has(clean)) return false;
        // A directory source is satisfied by any tracked file beneath it.
        for (const t of tracked) if (t.startsWith(`${clean}/`)) return false;
        return true;
      });
      expect(missing).toEqual([]);
    });
  }
});
