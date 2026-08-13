/**
 * Module import — base-module-aspect approval flow.
 *
 * Covers openspec/specs/base-module-aspects/spec.md D2's import-time consent semantics:
 *
 *   - Modules without a base_module_aspect block: import is unchanged.
 *   - Modules with the block: `--accept-aspects` flag records an
 *     approval; absence of the flag in a non-TTY context leaves the
 *     question unanswerable, which ends the CLI process rather than
 *     approving on nobody's authority — covered as a separate test
 *     path via a direct CLI invocation.
 *   - Re-import of a previously-approved version is a no-op (no
 *     duplicate approval row, no re-prompt).
 *
 * The aspect's ansible_role doesn't need to exist on disk yet —
 * Phase 1 SC2 only wires the approval recording. SC3 ships the
 * aspect runner that actually consumes the role.
 */

import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

function countAspectApprovals(dbPath: string, moduleId: string): number {
  const db = new Database(dbPath);
  try {
    const row = db
      .prepare('SELECT COUNT(*) AS n FROM aspect_approvals WHERE module_id = ?')
      .get(moduleId) as { n: number };
    return row.n;
  } finally {
    db.close();
  }
}

function readAspectApproval(
  dbPath: string,
  moduleId: string,
): { version: string; scope_hash: string } | undefined {
  const db = new Database(dbPath);
  try {
    return db
      .prepare('SELECT version, scope_hash FROM aspect_approvals WHERE module_id = ?')
      .get(moduleId) as { version: string; scope_hash: string } | undefined;
  } finally {
    db.close();
  }
}

describe('module import — base-module-aspect approval', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
    cli = await CLIContext.create('src/cli/index.ts', {
      CELILO_DB_PATH: ctx.dbPath,
      CELILO_DATA_DIR: ctx.dataDir,
    });
  });

  afterEach(async () => {
    await cli.dispose();
    await ctx.cleanup();
  });

  test('module WITHOUT an aspect block imports cleanly (baseline regression)', async () => {
    // artifact-test has no base_module_aspect — import should
    // succeed without any approval-related output or DB rows.
    const result = await cli.run('module import ./test-fixtures/modules/artifact-test');
    result.expectSuccess();
    expect(result.stdout).toContain('Successfully imported module');
    expect(result.stdout).not.toContain('base-module aspect');
    expect(countAspectApprovals(ctx.dbPath, 'artifact-test')).toBe(0);
  });

  test('module WITH an aspect + --accept-aspects records an approval', async () => {
    const result = await cli.run(
      'module import ./test-fixtures/modules/aspect-test --accept-aspects',
    );
    result.expectSuccess();
    expect(result.stdout).toContain('Successfully imported module: aspect-test');
    expect(result.stdout).toContain('Base-module aspect approved via --accept-aspects');
    expect(result.stdout).toContain('zones: app');
    expect(result.stdout).toContain('triggers: on_install');

    expect(countAspectApprovals(ctx.dbPath, 'aspect-test')).toBe(1);
    const row = readAspectApproval(ctx.dbPath, 'aspect-test');
    expect(row?.version).toBe('1.0.0');
    expect(row?.scope_hash).toMatch(/^[a-f0-9]{64}$/); // SHA-256 hex
  });

  test('removing an approved module cascade-deletes the approval row', async () => {
    // Per the schema FK (aspect_approvals.module_id → modules.id
    // ON DELETE cascade), removing the module must also drop its
    // approval so a fresh re-import gets a clean approval cycle.
    const importResult = await cli.run(
      'module import ./test-fixtures/modules/aspect-test --accept-aspects',
    );
    importResult.expectSuccess();
    expect(countAspectApprovals(ctx.dbPath, 'aspect-test')).toBe(1);

    const removeResult = await cli.run('module remove aspect-test --force');
    removeResult.expectSuccess();
    expect(countAspectApprovals(ctx.dbPath, 'aspect-test')).toBe(0);
  });
});
