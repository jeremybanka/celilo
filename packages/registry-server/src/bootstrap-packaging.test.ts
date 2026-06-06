/**
 * Lockstep gate (ISS-0046): the registry-server's on-demand `walkDir` packager
 * can't import the canonical node_modules-bundling rule at runtime (this server
 * ships standalone, with no @celilo deps), so it carries a structural copy.
 * This test imports the canonical rule directly (zero-dependency module, safe to
 * pull in at test time from the workspace) and asserts walkDir's actual output
 * conforms to it — so a drift in either copy fails here instead of shipping a
 * broken `.netapp`.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Canonical rule lives in apps/celilo; importing it cross-package is fine in a
// workspace test (it's not bundled into the standalone registry-sim image).
import { includeNodeModulesPath } from '../../../apps/celilo/src/module/packaging/package-rules';
import { walkDir } from './bootstrap';

describe('bootstrap walkDir stays in lockstep with the canonical packaging rule', () => {
  let dir: string;

  // Representative node_modules paths spanning both branches of the rule.
  const nmFiles = [
    'scripts/node_modules/@celilo/capabilities/src/dns-internal.ts',
    'scripts/node_modules/tldts/index.js',
    'scripts/node_modules/drizzle-orm/index.js',
    'scripts/node_modules/.bin/tldts',
    'node_modules/@celilo/capabilities/index.js',
    'node_modules/lodash/index.js',
    'node_modules/@celilo/e2e/index.js',
  ];

  function write(rel: string): void {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, 'x');
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'celilo-bootstrap-rule-'));
    write('manifest.yml');
    write('scripts/on-install.ts');
    for (const f of nmFiles) write(f);
  });

  afterEach(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it("walkDir's node_modules decisions match includeNodeModulesPath", () => {
    const bundled = new Set(walkDir(dir));
    for (const rel of nmFiles) {
      expect(bundled.has(rel)).toBe(includeNodeModulesPath(rel));
    }
  });

  it('bundles scripts deps (tldts), drops .bin shims and non-scripts cruft', () => {
    const bundled = new Set(walkDir(dir));
    expect(bundled.has('scripts/node_modules/tldts/index.js')).toBe(true);
    expect(bundled.has('scripts/node_modules/drizzle-orm/index.js')).toBe(true);
    expect(bundled.has('scripts/node_modules/.bin/tldts')).toBe(false);
    expect(bundled.has('node_modules/lodash/index.js')).toBe(false);
    expect(bundled.has('node_modules/@celilo/e2e/index.js')).toBe(false);
    expect(bundled.has('node_modules/@celilo/capabilities/index.js')).toBe(true);
  });
});
