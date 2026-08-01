/**
 * The CONSUMER gate. This server exists to deliver celilo's authoring docs into
 * a repo where the monorepo is NOT checked out — and its own `instructions` blob
 * opens by telling the agent to read `guide://module-development` first. Nothing
 * verified that doc was ever in the tarball: `resourceList()` deliberately omits
 * what it can't resolve, so in a bare `npm i @celilo/mcp-dev-server` all five
 * guide:// docs AND schema://manifest silently vanished (this package depends on
 * @celilo/capabilities but not @celilo/cli, so `cliDir()` and `repoRoot()` are
 * both null there — only the capability contracts survived).
 *
 * server.test.ts's 'every declared resource resolves in the monorepo' covers the
 * checkout; this covers the case the package is actually FOR. It packs the real
 * tarball (so prepack runs), extracts it outside the checkout, and asserts every
 * declared resource resolves from there.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const packageRoot = resolve(import.meta.dir, '..');
const workDir = mkdtempSync(join(tmpdir(), 'celilo-mcp-consumer-'));

afterAll(() => rmSync(workDir, { recursive: true, force: true }));

function run(cmd: string[], cwd: string): void {
  const r = spawnSync(cmd[0] as string, cmd.slice(1), { cwd, encoding: 'utf-8' });
  if (r.status !== 0) {
    throw new Error(`${cmd.join(' ')} failed (${r.status}):\n${r.stdout}\n${r.stderr}`);
  }
}

describe('bare consumer install (no monorepo)', () => {
  test('every declared resource resolves from the packed tarball', async () => {
    run(['bun', 'pm', 'pack', '--destination', workDir], packageRoot);
    const tarball = [...new Bun.Glob('*.tgz').scanSync(workDir)][0];
    expect(tarball).toBeTruthy();
    run(['tar', 'xzf', tarball as string], workDir);

    // The extracted copy sits in tmpdir, so its repo-root walk finds nothing —
    // exactly a consumer install. Give it the one dependency it declares.
    const extracted = join(workDir, 'package');
    await mkdir(join(extracted, 'node_modules/@celilo'), { recursive: true });
    symlinkSync(
      resolve(packageRoot, '../capabilities'),
      join(extracted, 'node_modules/@celilo/capabilities'),
    );

    const prevRoot = process.env.CELILO_REPO_ROOT;
    Reflect.deleteProperty(process.env, 'CELILO_REPO_ROOT');
    try {
      const mod: typeof import('../src/resources') = await import(
        join(extracted, 'src/resources.ts')
      );
      const served = new Set(mod.resourceList().map((r) => r.uri));
      const missing = mod.declaredResourceUris().filter((u) => !served.has(u));
      expect(missing).toEqual([]);
      // and the docs are real text, not empty placeholder files
      expect(mod.readResource('guide://module-development')[0]?.text.length).toBeGreaterThan(1000);
    } finally {
      if (prevRoot !== undefined) process.env.CELILO_REPO_ROOT = prevRoot;
    }
  }, 60_000);
});
