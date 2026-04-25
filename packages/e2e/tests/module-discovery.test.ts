import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findAllTestNames, findModulesWithMatchingTest } from '../src/cli/module-discovery';

function makeModule(root: string, name: string, tests: string[]): void {
  const moduleDir = join(root, name);
  mkdirSync(join(moduleDir, 'e2e'), { recursive: true });
  writeFileSync(join(moduleDir, 'manifest.yml'), `id: ${name}\ne2e:\n  tests_dir: e2e\n`);
  for (const t of tests) {
    writeFileSync(join(moduleDir, 'e2e', `${t}.test.ts`), '// fixture');
  }
}

describe('module-discovery', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cele2e-discovery-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('findAllTestNames discovers tests in direct child modules', () => {
    makeModule(root, 'caddy', ['caddy-direct-internet', 'caddy-wrong-zone']);
    makeModule(root, 'knot', ['knot-unbound-dns']);
    expect(findAllTestNames(root)).toEqual([
      'caddy-direct-internet',
      'caddy-wrong-zone',
      'knot-unbound-dns',
    ]);
  });

  test('findAllTestNames discovers tests one directory deeper (repo root case)', () => {
    const modulesDir = join(root, 'modules');
    mkdirSync(modulesDir, { recursive: true });
    makeModule(modulesDir, 'caddy', ['caddy-direct-internet']);
    expect(findAllTestNames(root)).toEqual(['caddy-direct-internet']);
  });

  test('findAllTestNames returns empty when no modules present', () => {
    mkdirSync(join(root, 'not-a-module'), { recursive: true });
    expect(findAllTestNames(root)).toEqual([]);
  });

  test('findAllTestNames includes tests from cwd when cwd itself is a module', () => {
    makeModule(root, 'caddy', ['caddy-direct-internet']);
    expect(findAllTestNames(join(root, 'caddy'))).toEqual(['caddy-direct-internet']);
  });

  test('findModulesWithMatchingTest matches a single module by substring', () => {
    makeModule(root, 'caddy', ['caddy-direct-internet']);
    makeModule(root, 'knot', ['knot-unbound-dns']);
    const matches = findModulesWithMatchingTest(root, 'caddy-direct');
    expect(matches.length).toBe(1);
    expect(matches[0].matchedTests).toEqual(['caddy-direct-internet']);
  });

  test('findModulesWithMatchingTest returns multiple modules when ambiguous', () => {
    makeModule(root, 'caddy', ['shared-test']);
    makeModule(root, 'knot', ['shared-test']);
    const matches = findModulesWithMatchingTest(root, 'shared');
    expect(matches.length).toBe(2);
  });

  test('findModulesWithMatchingTest returns empty on no match', () => {
    makeModule(root, 'caddy', ['caddy-direct-internet']);
    expect(findModulesWithMatchingTest(root, 'nonexistent')).toEqual([]);
  });

  test('skips node_modules and dotfiles', () => {
    makeModule(root, 'caddy', ['caddy-direct-internet']);
    makeModule(join(root, 'node_modules'), 'pkg', ['poison']);
    makeModule(join(root, '.cache'), 'pkg', ['poison']);
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    mkdirSync(join(root, '.cache'), { recursive: true });
    expect(findAllTestNames(root)).toEqual(['caddy-direct-internet']);
  });
});
