/**
 * Recurrence gate for ce-dae: the packer must take the monorepo root from its
 * caller (walking up from a start dir for apps/celilo/package.json), NOT derive
 * it from import.meta.dir. The old derivation assumed the script lived at
 * <repo>/packages/e2e/scripts/, which is false once @celilo/e2e is published —
 * ../../.. then resolves into the consumer's node_modules and every path ENOENTs.
 * `resolveRepoRoot` takes an explicit startDir so this needs no chdir.
 */

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveRepoRoot } from '../scripts/pack-celilo-packages';

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'pack-root-'));
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

test('resolves the checkout root from a subdir (as build.ts spawns with cwd: repoRoot)', () => {
  const root = join(tmp, 'infra');
  mkdirSync(join(root, 'apps', 'celilo'), { recursive: true });
  writeFileSync(join(root, 'apps', 'celilo', 'package.json'), '{"name":"@celilo/cli"}');
  const start = join(root, 'packages', 'e2e');
  mkdirSync(start, { recursive: true });

  expect(resolveRepoRoot(start)).toBe(root);
  expect(resolveRepoRoot(root)).toBe(root);
});

test('throws an actionable error in a consumer install — never ENOENTs on a derived path (ce-dae)', () => {
  // The published-tarball shape: scripts live under node_modules/@celilo/e2e,
  // and node_modules has no apps/celilo/ anywhere above it.
  const consumerScripts = join(tmp, 'node_modules', '@celilo', 'e2e', 'scripts');
  mkdirSync(consumerScripts, { recursive: true });

  expect(() => resolveRepoRoot(consumerScripts)).toThrow(/no celilo checkout found/);
});

test('a stray node_modules/modules does not make a consumer look like a checkout', () => {
  const consumer = join(tmp, 'node_modules', '@celilo', 'e2e');
  mkdirSync(join(tmp, 'node_modules', 'modules'), { recursive: true });
  mkdirSync(consumer, { recursive: true });

  expect(() => resolveRepoRoot(consumer)).toThrow(/no celilo checkout found/);
});
