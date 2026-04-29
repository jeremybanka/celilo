/**
 * Integration tests: deploy idempotency (T4) and mid-life config delta (T5).
 *
 * From packages/e2e/E2E_TEST_UPDATES.md:
 *
 *   T4 — "Re-running a deploy should be safe" is one of those contracts
 *   that's easy to break with a single `iptables -A` (instead of an
 *   idempotent `-C ... || -A`) and subtle — the only symptom is a
 *   slowly-corrupting state.
 *
 *   T5 — A config delta that *should* trigger artifact regeneration
 *   (e.g. operator added a hostname) gets dropped silently if a deploy
 *   step caches its inputs and skips on "nothing changed".
 *
 * Both tests use a minimal config-only fixture (`redeploy-test`) with
 * one templated artifact, run at the integration level — fast, no
 * docker, focused on the framework's deploy machinery.
 */

import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('deploy idempotency + mid-life config delta', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;

  const fixturePath = './test-fixtures/modules/redeploy-test';
  const moduleId = 'redeploy-test';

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

  function generatedTemplatePath(): string {
    return join(ctx.dataDir, 'modules', moduleId, 'generated', 'ansible', 'hostname.txt');
  }

  function readGeneratedTemplate(): string {
    return readFileSync(generatedTemplatePath(), 'utf-8');
  }

  /**
   * Snapshot of the bits of state a redeploy could plausibly mutate.
   * Two snapshots taken across an idempotent redeploy must compare
   * equal — anything that grows (capability rows, infrastructure
   * allocations) is a state-corruption red flag.
   */
  function captureRedeploySensitiveState(): {
    moduleConfigs: Array<{ key: string; value: string | null; valueJson: string | null }>;
    capabilities: Array<{ capabilityName: string; version: string; data: string }>;
    moduleState: string;
    moduleInfrastructure: number;
    generatedTemplate: string;
  } {
    const db = new Database(ctx.dbPath);
    try {
      const moduleConfigs = db
        .prepare(
          'SELECT key, value, value_json FROM module_configs WHERE module_id = ? ORDER BY key',
        )
        .all(moduleId) as Array<{ key: string; value: string | null; value_json: string | null }>;
      const capabilities = db
        .prepare(
          'SELECT capability_name, version, data FROM capabilities WHERE module_id = ? ORDER BY capability_name',
        )
        .all(moduleId) as Array<{ capability_name: string; version: string; data: string }>;
      const moduleRow = db.prepare('SELECT state FROM modules WHERE id = ?').get(moduleId) as
        | { state: string }
        | undefined;
      const infraCount = (
        db
          .prepare('SELECT COUNT(*) AS c FROM module_infrastructure WHERE module_id = ?')
          .get(moduleId) as { c: number }
      ).c;

      return {
        moduleConfigs: moduleConfigs.map((r) => ({
          key: r.key,
          value: r.value,
          valueJson: r.value_json,
        })),
        capabilities: capabilities.map((r) => ({
          capabilityName: r.capability_name,
          version: r.version,
          data: r.data,
        })),
        moduleState: moduleRow?.state ?? '',
        moduleInfrastructure: infraCount,
        generatedTemplate: readGeneratedTemplate(),
      };
    } finally {
      db.close();
    }
  }

  // ---------- T4 ----------

  test('T4: redeploying with no changes leaves state identical', async () => {
    (await cli.run(`module import ${fixturePath}`)).expectSuccess();
    (await cli.run(`module config set ${moduleId} hostname host-a`)).expectSuccess();

    (await cli.run(`module deploy ${moduleId} --no-interactive`)).expectSuccess();
    const before = captureRedeploySensitiveState();

    (await cli.run(`module deploy ${moduleId} --no-interactive`)).expectSuccess();
    const after = captureRedeploySensitiveState();

    expect(after).toEqual(before);
    // Defensive: in case the equality above is too loose for a future
    // schema change, also assert the things that previously broke in
    // similar bugs — capability rows and infra rows must NOT grow.
    expect(after.capabilities.length).toBe(before.capabilities.length);
    expect(after.moduleInfrastructure).toBe(before.moduleInfrastructure);
  }, 60_000);

  // ---------- T5 ----------

  test('T5: changing config between deploys regenerates artifacts with the new value', async () => {
    (await cli.run(`module import ${fixturePath}`)).expectSuccess();
    (await cli.run(`module config set ${moduleId} hostname host-a`)).expectSuccess();
    (await cli.run(`module deploy ${moduleId} --no-interactive`)).expectSuccess();

    expect(readGeneratedTemplate()).toContain('hostname=host-a');
    expect(readGeneratedTemplate()).not.toContain('hostname=host-b');

    // Operator changes the config and redeploys. The framework must
    // detect the delta and re-run template generation — otherwise
    // the deployed artifact would silently keep the old value.
    (await cli.run(`module config set ${moduleId} hostname host-b`)).expectSuccess();
    (await cli.run(`module deploy ${moduleId} --no-interactive`)).expectSuccess();

    expect(readGeneratedTemplate()).toContain('hostname=host-b');
    // Critically: the OLD value must be gone, not appended. A naive
    // generator that opens for append rather than truncate would
    // accumulate stale lines. (Caught by the earlier `toContain('host-a')`
    // having flipped to `not.toContain` after the redeploy — but
    // belt-and-suspenders here in case the assertion semantics drift.)
    expect(readGeneratedTemplate()).not.toContain('hostname=host-a');
  }, 60_000);
});
