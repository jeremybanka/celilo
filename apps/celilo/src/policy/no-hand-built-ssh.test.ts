/**
 * Recurrence gate for openspec/changes/unified-management-no-ssh/proposal.md: **modules never hand-build SSH,
 * and every raw-exec escape hatch is justified in writing.**
 *
 * The rules themselves live in `./module-script-scan`, because this is not the
 * only place they run — `.netapp` packaging applies the same scan at publish
 * time, which is the enforcement point that also covers a module built outside
 * this repo's CI. One definition, two callers.
 *
 * This file is the in-repo half: every production module script, on every
 * `bun test`.
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { formatViolations, moduleScriptFiles, scanModuleDirectory } from './module-script-scan';

/** Walk up from this test to the repo root (the dir holding both modules/ and apps/). */
function repoRoot(): string {
  let dir = import.meta.dir;
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, 'modules')) && existsSync(join(dir, 'apps'))) return dir;
    dir = resolve(dir, '..');
  }
  throw new Error('could not locate repo root (no ancestor with modules/ + apps/)');
}

function moduleDirs(): string[] {
  const modulesRoot = join(repoRoot(), 'modules');
  return readdirSync(modulesRoot)
    .map((m) => join(modulesRoot, m))
    .filter((d) => statSync(d).isDirectory() && existsSync(join(d, 'scripts')));
}

describe('recurrence gate: modules never hand-build SSH', () => {
  const dirs = moduleDirs();

  test('scans a non-trivial set of module scripts (sanity — the scan actually ran)', () => {
    const scanned = dirs.flatMap((d) => moduleScriptFiles(join(d, 'scripts')));
    expect(scanned.length).toBeGreaterThan(10);
  });

  test('no production module script hand-builds SSH, and every runAppCommand* is justified', () => {
    const violations = dirs.flatMap((d) => scanModuleDirectory(d));
    expect(violations, `Module script policy violations:\n${formatViolations(violations)}`).toEqual(
      [],
    );
  });
});
