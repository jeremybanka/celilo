/**
 * Recurrence gate for #550: bun.lock must record the versions main actually has.
 *
 * `changeset version` rewrites every bumped package.json and never touches
 * bun.lock, so each release left the lockfile recording the PREVIOUS versions.
 * Nothing caught it — `bun install --frozen-lockfile` validates dependency
 * RESOLUTION, and a workspace package's own `version` field is not a resolution
 * input, so frozen mode exits 0 on a lockfile that disagrees with main. The
 * drift was silent, and self-perpetuating: every release created the desync the
 * next one tripped on, and the first `bun install` of any kind rewrote it.
 *
 * Found at 5 of 12 versioned workspace entries drifted — exactly the five
 * packages the preceding release had published, and no others.
 *
 * This asserts the CONTRACT (the recorded version equals the real one) rather
 * than running an install and diffing, so it needs no network, no mutation of
 * the tree, and cannot itself dirty a publish (#544).
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');

interface LockWorkspace {
  name?: string;
  version?: string;
}

/** bun.lock is JSONC — trailing commas are legal and JSON.parse rejects them. */
function readLockWorkspaces(lockPath: string): Record<string, LockWorkspace> {
  const raw = readFileSync(lockPath, 'utf-8').replace(/,(\s*[}\]])/g, '$1');
  const lock = JSON.parse(raw) as { workspaces?: Record<string, LockWorkspace> };
  return lock.workspaces ?? {};
}

describe('bun.lock records the versions the workspace actually has', () => {
  test('no workspace package version differs from the lockfile', () => {
    const workspaces = readLockWorkspaces(join(REPO_ROOT, 'bun.lock'));
    const drifted: string[] = [];

    for (const [dir, meta] of Object.entries(workspaces)) {
      // The root entry ("") carries no version; only versioned members matter.
      if (!dir || !meta.version) continue;
      const pkgJsonPath = join(REPO_ROOT, dir, 'package.json');
      if (!existsSync(pkgJsonPath)) continue;
      const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as { version?: string };
      if (pkg.version && pkg.version !== meta.version) {
        drifted.push(`${meta.name ?? dir}: lock=${meta.version} package.json=${pkg.version}`);
      }
    }

    // Names the drift, so a failure says which release forgot to regenerate.
    expect(drifted).toEqual([]);
  });
});
