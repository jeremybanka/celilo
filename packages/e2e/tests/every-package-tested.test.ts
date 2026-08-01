/**
 * The rot killer for test coverage itself.
 *
 * The root `test` script now runs `bun run --filter '@celilo/*' test`, so any
 * @celilo/* package with a `test` script is picked up automatically. The hole
 * that leaves is a package that HAS tests but no `test` script — bun's filter
 * silently skips it and nothing anywhere goes red. That is exactly how
 * @celilo/mcp-dev-server's suite rotted to 10-pass/2-fail unnoticed, and how
 * @celilo/capabilities' 110 tests were never run in CI at all.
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
