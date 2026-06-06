/**
 * Packaging bundles the module's hook-script runtime deps in full (ISS-0046):
 * scripts/node_modules must land in the .netapp's checksummed payload so a
 * module's hooks resolve their third-party deps (e.g. tldts) on a target with
 * no reachable package registry. Other node_modules trees stay
 * @celilo/capabilities-only.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeChecksums } from './build';

describe('computeChecksums — scripts/node_modules bundling (ISS-0046)', () => {
  let dir: string;

  function write(rel: string, content = 'x'): void {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'celilo-build-test-'));
    write('manifest.yml', 'id: demo\n');
    write('scripts/on-install.ts');
    // Hook-script runtime closure — must all be bundled.
    write('scripts/node_modules/@celilo/capabilities/src/dns-internal.ts');
    write('scripts/node_modules/tldts/index.js');
    write('scripts/node_modules/drizzle-orm/index.js');
    // .bin holds symlink shims — excluded.
    write('scripts/node_modules/.bin/tldts');
    // A module-root node_modules: only @celilo/capabilities is kept.
    write('node_modules/@celilo/capabilities/index.js');
    write('node_modules/lodash/index.js');
    // e2e/ is never part of the deployed module.
    write('e2e/foo.test.ts');
  });

  afterEach(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it('bundles the full scripts/node_modules closure, drops .bin', async () => {
    const { files } = await computeChecksums(dir);
    const paths = Object.keys(files);

    expect(paths).toContain('scripts/node_modules/@celilo/capabilities/src/dns-internal.ts');
    expect(paths).toContain('scripts/node_modules/tldts/index.js');
    expect(paths).toContain('scripts/node_modules/drizzle-orm/index.js');
    expect(paths).not.toContain('scripts/node_modules/.bin/tldts');
  });

  it('keeps only @celilo/capabilities in a non-scripts node_modules', async () => {
    const { files } = await computeChecksums(dir);
    const paths = Object.keys(files);

    expect(paths).toContain('node_modules/@celilo/capabilities/index.js');
    expect(paths).not.toContain('node_modules/lodash/index.js');
  });

  it('excludes the module e2e/ directory and the manifest stays', async () => {
    const { files } = await computeChecksums(dir);
    const paths = Object.keys(files);

    expect(paths).toContain('manifest.yml');
    expect(paths).toContain('scripts/on-install.ts');
    expect(paths.some((p) => p.startsWith('e2e/'))).toBe(false);
  });
});
