/**
 * The two recurrence gates. Neither is a nice-to-have: each guards a claim
 * that dies quietly and invisibly if nothing checks it.
 *
 * §2.3 — no rung may derive a reachability verdict from the L3 result alone.
 * §1.2 — wellspring has no runtime dependency on `@celilo/*`.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const PACKAGE_DIR = join(import.meta.dir, '..');
const SRC = join(import.meta.dir);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
      continue;
    }
    if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) out.push(path);
  }
  return out;
}

describe('§2.3 — ICMP never gates a rung', () => {
  const rungFiles = sourceFiles(join(SRC, 'rungs'));

  test('there are rung files to check', () => {
    expect(rungFiles.length).toBeGreaterThan(0);
  });

  // The gate is structural rather than semantic on purpose: a rung that cannot
  // NAME the L3 result cannot branch on it. A rung may RUN an ICMP probe — L3
  // is one of the three depths and dropping it would be its own bug — but the
  // result may only travel into `assess`, never into a branch. Rungs consume
  // `verdict`; `depth.ts` is the only place allowed to look at `l3`.
  //
  // Strip comments first: the prose in these files discusses ICMP at length,
  // and it should be able to keep doing so.
  const codeOf = (file: string): string =>
    readFileSync(file, 'utf-8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

  for (const file of rungFiles) {
    const name = file.slice(PACKAGE_DIR.length + 1);

    test(`${name} does not read a depth result's L3 field`, () => {
      expect(codeOf(file)).not.toMatch(/\.l3\b/);
      expect(codeOf(file)).not.toMatch(/\bicmpFiltered\b/);
    });

    test(`${name} passes any L3 result straight into the depth primitive`, () => {
      const code = codeOf(file);
      if (!/\bicmpProbe\s*\(/.test(code)) return;

      // Running an ICMP probe obliges the file to hand its results to `assess`.
      expect(code).toMatch(/\bassess\s*\(/);

      // And every mention of `l3` must be either the destructuring that names
      // it or the `assess(...)` call that consumes it. Anything else — a
      // comparison, a condition, a message — is the file forming its own
      // opinion from ICMP.
      const offending = code
        .split('\n')
        .filter((line) => /\bl3\b/.test(line))
        .filter((line) => !/const\s*\[\s*l3\s*,/.test(line) && !/\bassess\s*\(/.test(line));
      expect(offending).toEqual([]);
    });
  }

  test('the resolution rung reaches its verdict through the depth primitive', () => {
    const src = readFileSync(join(SRC, 'rungs', 'resolution.ts'), 'utf-8');
    // It must probe all three depths and hand them to `assess`, not judge them.
    expect(src).toMatch(/assess\(/);
    expect(src).toMatch(/probe\.verdict/);
  });
});

describe('§1.2 — no runtime dependency on @celilo/*', () => {
  const pkg = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf-8')) as {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };

  test('no @celilo/* in dependencies, peerDependencies or optionalDependencies', () => {
    const runtime = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
    ];
    expect(runtime.filter((name) => name.startsWith('@celilo/'))).toEqual([]);
  });

  test('no source file imports from @celilo/*', () => {
    const offenders = sourceFiles(SRC).filter((file) =>
      /from\s+['"]@celilo\//.test(readFileSync(file, 'utf-8')),
    );
    expect(offenders).toEqual([]);
  });

  test('no source file reaches into the celilo app by relative path', () => {
    const offenders = sourceFiles(SRC).filter((file) =>
      /from\s+['"][./]*\.\.\/\.\.\/celilo\//.test(readFileSync(file, 'utf-8')),
    );
    expect(offenders).toEqual([]);
  });
});
