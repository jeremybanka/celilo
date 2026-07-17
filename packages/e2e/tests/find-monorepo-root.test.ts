/**
 * Recurrence gate for ce-dbc: findMonorepoRoot must key on a REAL celilo marker
 * (`apps/celilo/package.json`), not on any `modules/` directory. A stray empty
 * `node_modules/modules` (from a botched `bun add -g`) used to false-positive the
 * global node_modules as "the monorepo root", which skipped stageFromPublic() and
 * crashed the npm-consumer path (`cele2e build-infra` outside a checkout) in the
 * workspace packer. These tests pin the probe so that can't regress.
 */

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findMonorepoRoot } from '../src/cli/build';

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'find-root-'));
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

test('finds the root when apps/celilo/package.json exists', () => {
  const root = join(tmp, 'infra');
  mkdirSync(join(root, 'apps', 'celilo'), { recursive: true });
  writeFileSync(join(root, 'apps', 'celilo', 'package.json'), '{"name":"@celilo/cli"}');
  const start = join(root, 'packages', 'e2e');
  mkdirSync(start, { recursive: true });

  expect(findMonorepoRoot(start)).toBe(root);
});

test('a stray empty modules/ dir does NOT false-positive as a checkout (ce-dbc)', () => {
  // The exact shape that crashed: a `modules/` with no apps/celilo/ sibling,
  // mimicking ~/.bun/install/global/node_modules/modules.
  const fakeGlobal = join(tmp, 'node_modules');
  mkdirSync(join(fakeGlobal, 'modules'), { recursive: true });
  const start = join(fakeGlobal, '@celilo', 'e2e');
  mkdirSync(start, { recursive: true });

  expect(findMonorepoRoot(start)).toBeNull();
});

test('a consumer install with no monorepo returns null (falls through to stageFromPublic)', () => {
  const start = join(tmp, 'some', 'consumer', 'project');
  mkdirSync(start, { recursive: true });

  expect(findMonorepoRoot(start)).toBeNull();
});
