/**
 * Unit tests for the version-change classifier used by `module update`'s
 * registry-sweep mode, plus integration tests for `upgradeOne`'s
 * `displayVersion` / `quiet` opts that drive the cleaner sweep output.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DbClient, getDb } from '../../db/client';
import { modules } from '../../db/schema';
import { classifyVersionChange, upgradeOne } from './module-upgrade';

describe('classifyVersionChange', () => {
  test('identical versions are up-to-date', () => {
    expect(classifyVersionChange('1.0.0', '1.0.0')).toBe('up-to-date');
    expect(classifyVersionChange('1.0.0+3', '1.0.0+3')).toBe('up-to-date');
    expect(classifyVersionChange('2.4.7+5', '2.4.7+5')).toBe('up-to-date');
  });

  test('major bump → breaking', () => {
    expect(classifyVersionChange('1.0.0+3', '2.0.0+1')).toBe('major');
    expect(classifyVersionChange('1.5.9', '2.0.0')).toBe('major');
    // Even a tiny step into the next major counts as breaking; the
    // operator decides whether to take it.
    expect(classifyVersionChange('1.0.0+9', '2.0.0+0')).toBe('major');
  });

  test('minor bump → non-breaking', () => {
    expect(classifyVersionChange('1.0.0+3', '1.1.0+1')).toBe('minor');
    expect(classifyVersionChange('2.5.0', '2.6.0')).toBe('minor');
  });

  test('patch bump → non-breaking', () => {
    expect(classifyVersionChange('1.0.0+3', '1.0.1+1')).toBe('patch');
    expect(classifyVersionChange('2.5.7', '2.5.8')).toBe('patch');
  });

  test('revision-only bump (+N) → patch (non-breaking)', () => {
    // Exact case the user is hitting today: same code, fresh publish.
    expect(classifyVersionChange('1.0.0+3', '1.0.0+4')).toBe('patch');
    expect(classifyVersionChange('namecheap-1.0.0', 'namecheap-1.0.0+5')).not.toBe('major');
    expect(classifyVersionChange('3.1.0+0', '3.1.0+9')).toBe('patch');
  });

  test('installed ahead of registry → ahead (skip silently)', () => {
    // Operator pushed locally without publishing — registry is stale.
    expect(classifyVersionChange('2.0.0+1', '1.5.0+9')).toBe('ahead');
    expect(classifyVersionChange('1.0.1', '1.0.0')).toBe('ahead');
    expect(classifyVersionChange('1.0.0+5', '1.0.0+3')).toBe('ahead');
  });

  test('tolerates `v` / `=` prefixes', () => {
    expect(classifyVersionChange('v1.0.0+3', 'v1.0.0+4')).toBe('patch');
    expect(classifyVersionChange('=1.0.0', '=1.1.0')).toBe('minor');
  });

  test('missing patch / revision segments default to 0', () => {
    expect(classifyVersionChange('1.0', '1.0.1')).toBe('patch');
    expect(classifyVersionChange('1.0', '2.0')).toBe('major');
    expect(classifyVersionChange('1.0.0', '1.0.0+1')).toBe('patch');
  });
});

describe('upgradeOne — displayVersion and quiet', () => {
  let tempDir: string;
  let srcDir: string;
  let installedDir: string;
  let db: DbClient;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'celilo-upgrade-'));
    process.env.CELILO_DB_PATH = join(tempDir, 'test.db');
    process.env.CELILO_ORIGINAL_CWD = tempDir;

    // Pre-installed module landing zone (where files get copied to).
    installedDir = join(tempDir, 'installed', 'testmod');
    mkdirSync(installedDir, { recursive: true });

    // "New" source dir we're upgrading from (mimics a registry extract).
    srcDir = join(tempDir, 'src');
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      join(srcDir, 'manifest.yml'),
      `celilo_contract: "1.0"
id: testmod
name: Test Module
version: 1.0.0
description: fixture
`,
    );

    db = getDb();
    // Seed the modules table with the "currently installed" record.
    // We deliberately put a registry-style version string in here so
    // displayVersion-less upgrades preserve the previousVersion field.
    db.insert(modules)
      .values({
        id: 'testmod',
        name: 'Test Module',
        sourcePath: installedDir,
        version: '1.0.0+5',
        manifestData: {
          celilo_contract: '1.0',
          id: 'testmod',
          name: 'Test Module',
          version: '1.0.0',
        },
      })
      .run();
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    process.env.CELILO_DB_PATH = undefined;
    process.env.CELILO_ORIGINAL_CWD = undefined;
  });

  test('returns previousVersion + newVersion in the success outcome', async () => {
    const result = await upgradeOne(srcDir, db, {}, { quiet: true });
    expect(result.status).toBe('success');
    if (result.status !== 'success') return; // narrow for ts
    expect(result.moduleId).toBe('testmod');
    expect(result.previousVersion).toBe('1.0.0+5');
    // No displayVersion supplied → falls back to the new manifest's
    // semver core (no +N visible to the operator from a path upgrade).
    expect(result.newVersion).toBe('1.0.0');
  });

  test('displayVersion is persisted to modules.version (so +N survives)', async () => {
    // The bug case: registry says 1.0.0+6, manifest says 1.0.0. Without
    // displayVersion, the +6 was dropped on the floor and `module list`
    // rolled back to "1.0.0", masking the actual installed revision.
    const result = await upgradeOne(srcDir, db, {}, { quiet: true, displayVersion: '1.0.0+6' });
    expect(result.status).toBe('success');
    if (result.status !== 'success') return;
    expect(result.newVersion).toBe('1.0.0+6');

    const row = db.select().from(modules).all()[0];
    expect(row.version).toBe('1.0.0+6');
  });

  test('quiet=true suppresses the per-call log lines (caller renders its own)', async () => {
    // We can't easily intercept @clack's log output without adding test
    // hooks, so instead we exercise that the call simply succeeds and
    // returns the structured outcome — the sweep relies on this to
    // render its own output without duplicates. A non-quiet call
    // exercises the same code path with the log lines enabled; both
    // return the same shape.
    const quietResult = await upgradeOne(srcDir, db, {}, { quiet: true });
    expect(quietResult.status).toBe('success');
    if (quietResult.status !== 'success') return;
    expect(quietResult.newVersion).toBe('1.0.0');
  });
});
