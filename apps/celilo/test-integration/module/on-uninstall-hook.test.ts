/**
 * Integration test: `celilo module remove` invokes the module's
 * `on_uninstall` hook before deleting the module row.
 *
 * Regression guard for T1a in packages/e2e/E2E_TEST_UPDATES.md. Before
 * T1a landed, the manifest schema, contracts, and hook-name union all
 * documented `on_uninstall` but `module remove` never invoked it —
 * authentik's `scripts/teardown.ts` was dead code. This test imports a
 * minimal fixture whose teardown writes a marker file, then asserts
 * the file appears after `module remove`.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('module remove invokes on_uninstall', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  let markerPath: string;

  const fixturePath = './test-fixtures/modules/teardown-test';
  const moduleId = 'teardown-test';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
    markerPath = join(
      tmpdir(),
      `celilo-teardown-marker-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    cli = await CLIContext.create('src/cli/index.ts', {
      CELILO_DB_PATH: ctx.dbPath,
      CELILO_DATA_DIR: ctx.dataDir,
      // Picked up by the fixture's teardown.ts to write the marker.
      TEARDOWN_TEST_MARKER: markerPath,
    });
  });

  afterEach(async () => {
    await cli.dispose();
    await ctx.cleanup();
    if (existsSync(markerPath)) unlinkSync(markerPath);
  });

  test('writes the marker file (proving teardown.ts ran)', async () => {
    (await cli.run(`module import ${fixturePath}`)).expectSuccess();
    expect(existsSync(markerPath)).toBe(false);

    const removeResult = await cli.run(`module remove ${moduleId}`);
    removeResult.expectSuccess();

    expect(existsSync(markerPath)).toBe(true);
    expect(readFileSync(markerPath, 'utf-8')).toContain('teardown ran');
  }, 60_000);

  test('removal succeeds when on_uninstall throws (best-effort cleanup)', async () => {
    (await cli.run(`module import ${fixturePath}`)).expectSuccess();

    // Force the hook to throw by pointing the marker at an unwritable path.
    cli = await CLIContext.create('src/cli/index.ts', {
      CELILO_DB_PATH: ctx.dbPath,
      CELILO_DATA_DIR: ctx.dataDir,
      TEARDOWN_TEST_MARKER: '/nonexistent-dir/cannot-write-here',
    });

    // --force skips the "continue removing despite hook failure?" prompt.
    const removeResult = await cli.run(`module remove ${moduleId} --force`);
    removeResult.expectSuccess();
    // Module should be gone from the DB even though the hook failed.
    const listResult = await cli.run('module list');
    expect(listResult.stdout).not.toContain(moduleId);
  }, 60_000);
});
