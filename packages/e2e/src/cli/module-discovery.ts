/**
 * Walks the cwd tree to find Celilo modules and their e2e tests.
 *
 * Used so that `cele2e run <test-name>` works from `infra/modules/` (or the
 * repo root) without needing to cd into the module first, and so tab
 * completion can suggest test names discovered across all modules.
 *
 * Scans direct subdirs and one level deeper — covers `modules/` (where each
 * subdir is a module) and `infra/` (where `modules/<name>/` is one level
 * deeper).
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

const MAX_DEPTH = 2;

function readManifestTestsDir(manifestPath: string): string | undefined {
  try {
    const parsed = parseYaml(readFileSync(manifestPath, 'utf-8')) as {
      e2e?: { tests_dir?: string };
    };
    return parsed?.e2e?.tests_dir;
  } catch {
    return undefined;
  }
}

function listTestNames(testsPath: string): string[] {
  if (!existsSync(testsPath)) return [];
  try {
    return readdirSync(testsPath)
      .filter((f) => f.endsWith('.test.ts'))
      .map((f) => f.replace(/\.test\.ts$/, ''));
  } catch {
    return [];
  }
}

function isModule(dir: string): { manifestPath: string; testsPath: string } | null {
  const manifestPath = join(dir, 'manifest.yml');
  if (!existsSync(manifestPath)) return null;
  // Match the runner's resolution: prefer e2e.tests_dir from the manifest,
  // fall back to a conventional e2e/ directory at the module root.
  const testsDir = readManifestTestsDir(manifestPath) ?? 'e2e';
  return { manifestPath, testsPath: resolve(dir, testsDir) };
}

function walkModules(cwd: string, visit: (moduleDir: string, testsPath: string) => void): void {
  function scan(dir: string, depth: number): void {
    if (depth > MAX_DEPTH) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.startsWith('.') || entry === 'node_modules') continue;
      const subdir = join(dir, entry);
      try {
        if (!statSync(subdir).isDirectory()) continue;
      } catch {
        continue;
      }
      const mod = isModule(subdir);
      if (mod) {
        visit(subdir, mod.testsPath);
      } else if (depth < MAX_DEPTH) {
        scan(subdir, depth + 1);
      }
    }
  }
  scan(cwd, 1);
}

export interface ModuleTestMatch {
  moduleDir: string;
  matchedTests: string[];
}

/**
 * Find modules under `cwd` whose e2e dir contains a test name including `pattern`.
 * Used by `cele2e run <pattern>` when invoked outside any module dir.
 */
export function findModulesWithMatchingTest(cwd: string, pattern: string): ModuleTestMatch[] {
  const results: ModuleTestMatch[] = [];
  walkModules(cwd, (moduleDir, testsPath) => {
    const matched = listTestNames(testsPath).filter((t) => t.includes(pattern));
    if (matched.length > 0) results.push({ moduleDir, matchedTests: matched });
  });
  return results;
}

/**
 * Collect all test names reachable from `cwd`. Includes tests in cwd itself
 * (when cwd is a module) and tests in any module discovered under cwd.
 */
export function findAllTestNames(cwd: string): string[] {
  const names = new Set<string>();
  const cwdMod = isModule(cwd);
  if (cwdMod) {
    for (const n of listTestNames(cwdMod.testsPath)) names.add(n);
  }
  walkModules(cwd, (_moduleDir, testsPath) => {
    for (const n of listTestNames(testsPath)) names.add(n);
  });
  return Array.from(names).sort();
}

/**
 * Return the absolute paths of all modules discoverable under `cwd` that have
 * an e2e tests directory containing at least one `*.test.ts` file.
 */
export function findAllModules(cwd: string): string[] {
  const modules: string[] = [];
  walkModules(cwd, (moduleDir, testsPath) => {
    if (listTestNames(testsPath).length > 0) modules.push(moduleDir);
  });
  return modules.sort();
}
