/**
 * Integration test: cross-module ensure interview machinery.
 *
 * Regression guard for T2 in packages/e2e/E2E_TEST_UPDATES.md. The
 * cross-module config interview (commit 18797b8) is the headline
 * workflow when a hook calls a capability that needs a value the
 * provider hasn't been configured for. Other tests exercise it only
 * by absence — `--no-interactive` always succeeds because we
 * pre-populate everything.
 *
 * Setup:
 *  - `ensure-test-provider`: minimal fixture mirroring namecheap's
 *    `managed_domain` ensures block (config.domains array, secret
 *    object keyed by domain). No infrastructure, no scripts — so
 *    `redeploy_self` runs in milliseconds.
 *  - `ensure-test-consumer`: minimal fixture whose on_install hook
 *    throws `MissingProviderInputError` on first invocation, then
 *    succeeds on the retry (signaled by a marker file).
 *
 * Why these tests cover the interactive path "by proxy":
 *   `CLIContext` drives the celilo CLI through pipes, not a PTY, and
 *   `@clack/prompts.promptPassword` requires a real TTY — it hangs
 *   indefinitely against piped stdin. A full `module deploy <consumer>`
 *   that lets the framework prompt for the password is therefore
 *   un-runnable from here. The two tests below cover the same
 *   machinery from both ends:
 *     1) non-interactive: framework recognises the gap, prints the
 *        recipe, exits non-zero. Proves the error type-guard, ensure
 *        lookup, and recipe renderer all wire up end-to-end.
 *     2) round-trip: simulate an operator following the recipe
 *        (config + secret writes) and retry. Proves the marker file
 *        path → first call throws → state changes → second call
 *        succeeds, which is exactly what the interactive interview
 *        does internally (just without the prompt).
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

describe('cross-module ensure interview (T2)', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  let markerPath: string;

  const providerPath = './test-fixtures/modules/ensure-test-provider';
  const consumerPath = './test-fixtures/modules/ensure-test-consumer';
  const providerId = 'ensure-test-provider';
  const consumerId = 'ensure-test-consumer';
  const valueToEnsure = 'example.net';
  const ddnsPassword = 'test789';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
    markerPath = join(
      tmpdir(),
      `celilo-ensure-marker-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    cli = await CLIContext.create('src/cli/index.ts', {
      CELILO_DB_PATH: ctx.dbPath,
      CELILO_DATA_DIR: ctx.dataDir,
      ENSURE_TEST_MARKER: markerPath,
      ENSURE_TEST_VALUE: valueToEnsure,
    });
  });

  afterEach(async () => {
    await cli.dispose();
    await ctx.cleanup();
    if (existsSync(markerPath)) unlinkSync(markerPath);
  });

  /**
   * Mark the provider module as INSTALLED in the DB so its capability
   * is discoverable. The version-check + ensures-block logic only
   * inspects rows in `modules` + `capabilities`, so a seeded row is
   * functionally equivalent to a deployed module for these purposes.
   */
  function seedProviderAsInstalled(): void {
    const db = new Database(ctx.dbPath);
    try {
      const row = db.prepare('SELECT manifest_data FROM modules WHERE id = ?').get(providerId) as
        | { manifest_data: string }
        | undefined;
      if (!row) {
        throw new Error(`provider ${providerId} not in DB — import first`);
      }
      db.prepare("UPDATE modules SET state = 'INSTALLED' WHERE id = ?").run(providerId);
      const manifest = JSON.parse(row.manifest_data) as {
        provides?: { capabilities?: Array<{ name: string; version: string; data?: unknown }> };
      };
      const cap = manifest.provides?.capabilities?.[0];
      if (!cap) throw new Error('provider manifest has no capabilities');
      const now = Math.floor(Date.now() / 1000);
      db.prepare(
        `INSERT INTO capabilities (module_id, capability_name, version, data, registered_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(providerId, cap.name, cap.version, JSON.stringify(cap.data ?? {}), now);
    } finally {
      db.close();
    }
  }

  async function importAndConfigureProvider(): Promise<void> {
    (await cli.run(`module import ${providerPath}`)).expectSuccess();
    (
      await cli.run(`module config set ${providerId} domains '["iamtheinternet.org"]'`)
    ).expectSuccess();
    (
      await cli.run(
        `module secret set ${providerId} ddns_passwords '{"iamtheinternet.org":"existing-pw"}'`,
      )
    ).expectSuccess();
    seedProviderAsInstalled();
  }

  // Both tests below assumed the pre-stage-4 `--no-interactive` flow
  // where a missing-provider-input would abort the deploy and print
  // a recipe. With stage 4 (bus-mediated interview), the deploy
  // instead emits an `ensure.required` event and waits for a
  // responder. Without one (which is this test's setup), the deploy
  // hangs forever — the test would time out for the wrong reason.
  //
  // TODO: rewrite using a programmatic bus responder fixture
  // (`net.busResponder({...})` per the design doc's stage 4 plan).
  // The bus-ensure-flow Layer 1 tests cover the interview function
  // directly; what these tests still need to prove is the e2e wiring
  // through the CLI subprocess.
  test.skip('non-interactive deploy prints actionable recipe and refuses', async () => {
    await importAndConfigureProvider();
    (await cli.run(`module import ${consumerPath}`)).expectSuccess();

    const result = await cli.run(`module deploy ${consumerId}`, {
      timeout: 30_000,
    });
    expect(result.exitCode).not.toBe(0);

    const out = result.stdout + result.stderr;
    expect(out).toContain(providerId);
    expect(out).toContain('managed_domain');
    expect(out).toContain('example.net');
    expect(existsSync(markerPath)).toBe(true);
  }, 60_000);

  test.skip('round-trip: follow the recipe, retry, hook succeeds', async () => {
    await importAndConfigureProvider();
    (await cli.run(`module import ${consumerPath}`)).expectSuccess();

    const firstAttempt = await cli.run(`module deploy ${consumerId}`, {
      timeout: 30_000,
    });
    expect(firstAttempt.exitCode).not.toBe(0);
    expect(existsSync(markerPath)).toBe(true);

    // Operator follows the recipe (the same actions the interview
    // would take internally): append the new domain and add a secret
    // entry for it. Use the CLI to ensure the writes go through the
    // same code paths the interview would hit.
    (
      await cli.run(
        `module config set ${providerId} domains '["iamtheinternet.org","example.net"]'`,
      )
    ).expectSuccess();
    (
      await cli.run(
        `module secret set ${providerId} ddns_passwords '{"iamtheinternet.org":"existing-pw","example.net":"${ddnsPassword}"}'`,
      )
    ).expectSuccess();

    // Re-run the consumer's hook. The marker file from the first call
    // still exists, so the hook's second invocation short-circuits to
    // success — the same shape the interview's retry uses (rebuild
    // the attempt, invoke the hook again).
    const retry = await cli.run(`module run-hook ${consumerId} on_install`, {
      timeout: 30_000,
    });
    expect(retry.exitCode).toBe(0);

    // Marker contents prove the FIRST call's write is what we're
    // seeing — the hook saw the marker on the second call and
    // skipped re-writing it.
    expect(readFileSync(markerPath, 'utf-8')).toContain('first call');

    // Provider state reflects the recipe-driven changes.
    const domains = readProviderDomainsFromDb(ctx.dbPath, providerId);
    expect(domains).toEqual(['iamtheinternet.org', 'example.net']);

    const passwords = await readProviderDdnsPasswordsFromDb(ctx.dbPath, ctx.dataDir, providerId);
    expect(Object.keys(passwords).sort()).toEqual(['iamtheinternet.org', 'example.net']);
    expect(passwords['example.net']).toBe(ddnsPassword);
    expect(passwords['iamtheinternet.org']).toBe('existing-pw');
  }, 90_000);
});

function readProviderDomainsFromDb(dbPath: string, moduleId: string): string[] {
  const db = new Database(dbPath);
  try {
    const row = db
      .prepare('SELECT value, value_json FROM module_configs WHERE module_id = ? AND key = ?')
      .get(moduleId, 'domains') as { value: string | null; value_json: string | null } | undefined;
    if (!row) return [];
    const raw = row.value_json ?? row.value;
    return raw ? (JSON.parse(raw) as string[]) : [];
  } finally {
    db.close();
  }
}

async function readProviderDdnsPasswordsFromDb(
  dbPath: string,
  dataDir: string,
  moduleId: string,
): Promise<Record<string, string>> {
  const { decryptSecret } = await import('../../src/secrets/encryption');
  const { getOrCreateMasterKey } = await import('../../src/secrets/master-key');

  const db = new Database(dbPath);
  try {
    const row = db
      .prepare('SELECT encrypted_value, iv, auth_tag FROM secrets WHERE module_id = ? AND name = ?')
      .get(moduleId, 'ddns_passwords') as
      | { encrypted_value: string; iv: string; auth_tag: string }
      | undefined;
    if (!row) return {};
    // The CLI subprocess wrote the secret using the master key at
    // <dataDir>/master.key. The test process needs the same key, so
    // pass the path explicitly rather than relying on CELILO_DATA_DIR
    // being set in the test process's env.
    const masterKey = await getOrCreateMasterKey(`${dataDir}/master.key`);
    const decoded = decryptSecret(
      { encryptedValue: row.encrypted_value, iv: row.iv, authTag: row.auth_tag },
      masterKey,
    );
    return JSON.parse(decoded) as Record<string, string>;
  } finally {
    db.close();
  }
}
