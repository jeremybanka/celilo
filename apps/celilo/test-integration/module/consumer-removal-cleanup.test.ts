/**
 * The recurrence gate for openspec/changes/consumer-removal-cleanup.
 *
 * WHAT IT GUARDS. Removal used to touch one side of a two-sided arrangement:
 * `module remove` deleted celilo's rows and told no provider, so a caddy site
 * block, a DNAT rule or an OIDC client survived a module that no longer existed,
 * with nothing in the registry left to explain it. Every provider of a
 * capability the departing module consumed must now be told.
 *
 * WHAT IT ASSERTS, and why that shape. It asserts a RECORDING, not a refusal
 * (design D6). The operator reversed the original semantics: a failed withdrawal
 * does NOT block the removal — the consumer goes, and the PROVIDER carries the
 * ERROR. So the gate has to prove four things at once, because any one of them
 * alone is satisfiable by a dispatcher that does nothing:
 *
 *   1. the removal SUCCEEDS even though a provider threw,
 *   2. the consumer is actually gone,
 *   3. the failing PROVIDER is ERROR, naming the departing consumer,
 *   4. a second, healthy provider STILL RAN (D13 — dispatch continues past a
 *      failure).
 *
 * (4) is the one that catches a dispatcher that stops at the first throw, and
 * (3) is the one that catches a dispatcher that swallows it. A gate asserting
 * only "removal succeeded" passes trivially against code that never dispatched.
 */

import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('consumer removal tells every provider (celilo#847)', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  /** Where the healthy provider records that its hook actually ran. */
  let markerPath: string;

  const failingProviderId = 'cleanup-test-provider';
  const healthyProviderId = 'cleanup-test-provider-ok';
  const consumerId = 'cleanup-test-consumer';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
    markerPath = join(
      tmpdir(),
      `celilo-cleanup-marker-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    cli = await CLIContext.create('src/cli/index.ts', {
      CELILO_DB_PATH: ctx.dbPath,
      CELILO_DATA_DIR: ctx.dataDir,
      CLEANUP_TEST_MARKER: markerPath,
    });
  });

  afterEach(async () => {
    await cli.dispose();
    await ctx.cleanup();
    if (existsSync(markerPath)) unlinkSync(markerPath);
  });

  /** Consumers the healthy provider was told about. */
  const toldAbout = (): string[] =>
    existsSync(markerPath) ? readFileSync(markerPath, 'utf8').split('\n').filter(Boolean) : [];

  /**
   * Mark an imported provider INSTALLED and register its capability.
   *
   * Capabilities are registered at import, but the dispatch deliberately skips
   * providers in a pre-deploy state (D8), so the fixture has to be deployed for
   * the gate to exercise anything. These fixtures have no infrastructure, so
   * there is nothing a real deploy would do that this does not.
   */
  function seedAsInstalled(moduleId: string): void {
    const db = new Database(ctx.dbPath);
    try {
      const row = db.prepare('SELECT manifest_data FROM modules WHERE id = ?').get(moduleId) as
        | { manifest_data: string }
        | undefined;
      if (!row) throw new Error(`${moduleId} not in DB — import first`);
      db.prepare("UPDATE modules SET state = 'INSTALLED' WHERE id = ?").run(moduleId);
      const manifest = JSON.parse(row.manifest_data) as {
        provides?: { capabilities?: Array<{ name: string; version: string; data?: unknown }> };
      };
      const cap = manifest.provides?.capabilities?.[0];
      if (!cap) throw new Error(`${moduleId} manifest has no capabilities`);
      db.prepare(
        `INSERT INTO capabilities (module_id, capability_name, version, data, registered_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        moduleId,
        cap.name,
        cap.version,
        JSON.stringify(cap.data ?? {}),
        Math.floor(Date.now() / 1000),
      );
    } finally {
      db.close();
    }
  }

  /** The module's row, or null when it is gone. (bun:sqlite returns null, not undefined.) */
  function moduleRow(moduleId: string): { state: string; error_message: string | null } | null {
    const db = new Database(ctx.dbPath);
    try {
      return db.prepare('SELECT state, error_message FROM modules WHERE id = ?').get(moduleId) as {
        state: string;
        error_message: string | null;
      } | null;
    } finally {
      db.close();
    }
  }

  async function importAll(): Promise<void> {
    (await cli.run('module import ./test-fixtures/modules/cleanup-test-provider')).expectSuccess();
    (
      await cli.run('module import ./test-fixtures/modules/cleanup-test-provider-ok')
    ).expectSuccess();
    (await cli.run('module import ./test-fixtures/modules/cleanup-test-consumer')).expectSuccess();
    seedAsInstalled(failingProviderId);
    seedAsInstalled(healthyProviderId);
  }

  test('a failed withdrawal does not block the removal, and is recorded on the PROVIDER', async () => {
    await importAll();

    const removal = await cli.run(`module remove ${consumerId} --force`);

    // 1. The removal succeeded. Blocking here was the ORIGINAL semantics and the
    //    operator reversed it: one unreachable provider must not wedge every
    //    removal in the fleet.
    removal.expectSuccess();

    // 2. The consumer is actually gone — not merely reported as removed.
    //    Checked against the DB rather than `module list` output: the fixtures'
    //    descriptions mention the consumer by name, so a substring match on the
    //    listing passes for the wrong reason.
    expect(moduleRow(consumerId)).toBeNull();

    // 3. The failing PROVIDER carries the record, not the module that was
    //    removed. "we can't really assume we know what happened in the
    //    uninstall" — the hook is a full converge, so ERROR is the honest label
    //    for a provider whose state is now unknown.
    const provider = moduleRow(failingProviderId);
    expect(provider?.state).toBe('ERROR');
    // Named, because the finding is read long after the removal by someone with
    // no reason to connect the two.
    expect(provider?.error_message).toContain(consumerId);
  });

  test('a provider that threw does not stop the others from being told (D13)', async () => {
    await importAll();

    (await cli.run(`module remove ${consumerId} --force`)).expectSuccess();

    // The healthy provider records what it was told. Stopping at the first
    // failure would leave MORE providers holding state for a module that is
    // about to disappear — the exact failure this change exists to fix.
    expect(toldAbout()).toEqual([consumerId]);

    // ...and it is NOT dragged into ERROR by its neighbour's failure.
    expect(moduleRow(healthyProviderId)?.state).toBe('INSTALLED');
  });

  test('a PAUSED provider is skipped, warned about, and NOT marked ERROR (D7)', async () => {
    await importAll();
    (await cli.run(`module pause ${failingProviderId} --reason "gate"`)).expectSuccess();

    const removal = await cli.run(`module remove ${consumerId} --force`);
    removal.expectSuccess();

    // Nothing was attempted, so nothing is unknown — the distinction between a
    // skip and a failure is the whole reason the paused case is separate.
    const provider = moduleRow(failingProviderId);
    expect(provider?.state).toBe('PAUSED');
    expect(provider?.error_message ?? '').not.toContain(consumerId);

    // A skip is not a stop: the other provider is still told. (That the skip is
    // also WARNED about is asserted in `services/consumer-cleanup.test.ts`,
    // against the logger directly — clack-formatted CLI output is the wrong
    // place to assert a message.)
    expect(toldAbout()).toEqual([consumerId]);
  });
});
