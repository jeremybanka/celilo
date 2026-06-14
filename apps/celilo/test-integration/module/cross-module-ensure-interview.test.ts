/**
 * Integration test: cross-module ensure interview machinery via the bus.
 *
 * Regression guard for T2 in packages/e2e/E2E_TEST_UPDATES.md. The
 * cross-module config interview is the headline workflow when a
 * hook calls a capability that needs a value the provider hasn't
 * been configured for.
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
 * Stage 4 model (bus-mediated): the deploy emits an
 * `ensure.required.<provider>.<id>` event when the hook surfaces
 * MissingProviderInputError. A responder (here, our test fixture)
 * answers — config-target values arrive in `reply.values`; secret-
 * target values are written to the encrypted store out-of-band and
 * the reply carries `acknowledged: true`. The deploy applies
 * config-target values, runs the provider's `post: redeploy_self`,
 * then retries the consumer's hook. Marker file proves the first
 * call ran (forcing the error), second call sees the marker and
 * short-circuits to success.
 */

import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startBusResponderFixture } from '../../src/test-utils/bus-responder';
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

  test('round-trip: bus responder fields ensure.required, deploy retries hook, succeeds', async () => {
    await importAndConfigureProvider();
    (await cli.run(`module import ${consumerPath}`)).expectSuccess();

    const responder = startBusResponderFixture({
      busDbPath: ctx.busDbPath,
      celiloDbPath: ctx.dbPath,
      dataDir: ctx.dataDir,
      ensures: {
        [`${providerId}.managed_domain`]: {
          // ensure-test-provider's managed_domain has only one
          // set_in_object input (the secret). The append_to_array
          // input applies deterministically — never reaches the bus.
          secretValues: { 'secret.ddns_passwords': ddnsPassword },
        },
      },
    });

    try {
      const deploy = await cli.run(`module deploy ${consumerId}`, {
        timeout: 60_000,
      });
      // The full bus-mediated round-trip should complete: hook fires,
      // throws MissingProviderInputError, deploy emits ensure event,
      // responder fields it (writes secret out-of-band), deploy
      // applies append_to_array deterministic, redeploys provider,
      // retries hook (marker present → succeeds).
      expect(deploy.exitCode).toBe(0);

      // Responder saw exactly the ensure event the deploy fires.
      expect(responder.seenEnsureKeys()).toEqual([`${providerId}.managed_domain`]);
      const payload = responder.seenEnsurePayloads()[0];
      expect(payload.provider).toBe(providerId);
      expect(payload.ensureId).toBe('managed_domain');
      expect(payload.triggerValue).toBe(valueToEnsure);
      // Only set_in_object inputs reach the bus; append_to_array is
      // off-bus (deterministic, applied by the deploy directly).
      expect(payload.inputs.map((i) => i.target)).toEqual(['secret.ddns_passwords']);
      // The bus payload must NEVER carry the secret value.
      expect(JSON.stringify(payload)).not.toContain(ddnsPassword);

      // Marker proves the hook's first invocation actually ran.
      expect(existsSync(markerPath)).toBe(true);
      expect(readFileSync(markerPath, 'utf-8')).toContain('first call');

      // Provider state reflects the bus-driven changes: domain
      // appended deterministically, secret merged out-of-band.
      const domains = readProviderDomainsFromDb(ctx.dbPath, providerId);
      expect([...domains].sort()).toEqual(['iamtheinternet.org', valueToEnsure].sort());

      const passwords = await readProviderDdnsPasswordsFromDb(ctx.dbPath, ctx.dataDir, providerId);
      expect(Object.keys(passwords).sort()).toEqual(['iamtheinternet.org', valueToEnsure].sort());
      expect(passwords[valueToEnsure]).toBe(ddnsPassword);
      expect(passwords['iamtheinternet.org']).toBe('existing-pw');
    } finally {
      responder.close();
    }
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
