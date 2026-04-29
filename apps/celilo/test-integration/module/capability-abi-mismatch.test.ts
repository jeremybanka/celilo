/**
 * Integration test: deploy refuses incompatible capability versions.
 *
 * Regression guard for T3 in packages/e2e/E2E_TEST_UPDATES.md. The
 * `dns_registrar 4.0.0` cut from the multi-domain DDNS work was a hard
 * break — future capability bumps will be similar. The framework must
 * refuse mismatched versions loudly at deploy time (not just in `system
 * audit`), naming the requiring module, the version it asks for, the
 * version actually present, and how to fix it.
 *
 * Setup: a hand-crafted fixture module declares it requires
 * `dns_registrar@5.0.0`. The test seeds a provider for `dns_registrar`
 * at version `4.0.0` directly into the DB (we don't actually deploy
 * namecheap, since that would require Proxmox / VPS state we don't
 * have in CI; the version-check logic only reads from the capabilities
 * table, so a seeded row is functionally equivalent).
 */

import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('deploy refuses on capability version mismatch', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;

  const fixturePath = './test-fixtures/modules/abi-mismatch-test';
  const moduleId = 'abi-mismatch-test';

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

  /**
   * Insert a stub provider module + capability row directly into the
   * test DB. Skips the normal import/deploy flow because we only care
   * about the version comparison logic — the provider doesn't need to
   * be runnable for that.
   */
  function seedProvider(opts: {
    providerModuleId: string;
    capabilityName: string;
    capabilityVersion: string;
    state: 'INSTALLED' | 'VERIFIED';
  }): void {
    const db = new Database(ctx.dbPath);
    try {
      const now = Math.floor(Date.now() / 1000);
      db.prepare(
        `INSERT INTO modules (id, name, version, description, state, manifest_data, source_path, imported_at)
         VALUES (?, ?, '1.0.0', 'seeded provider for tests', ?, '{}', '/tmp/seeded', ?)`,
      ).run(opts.providerModuleId, opts.providerModuleId, opts.state, now);
      db.prepare(
        `INSERT INTO capabilities (module_id, capability_name, version, data, registered_at)
         VALUES (?, ?, ?, '{}', ?)`,
      ).run(opts.providerModuleId, opts.capabilityName, opts.capabilityVersion, now);
    } finally {
      db.close();
    }
  }

  test('refuses with clear, actionable error citing both versions', async () => {
    seedProvider({
      providerModuleId: 'fake-namecheap',
      capabilityName: 'dns_registrar',
      capabilityVersion: '4.0.0',
      state: 'INSTALLED',
    });

    (await cli.run(`module import ${fixturePath}`)).expectSuccess();

    const result = await cli.run(`module deploy ${moduleId} --no-interactive`);
    expect(result.exitCode).not.toBe(0);

    const output = result.stdout + result.stderr;

    // The requiring module is named.
    expect(output).toContain(moduleId);
    // The requested version is named.
    expect(output).toContain('5.0.0');
    // The present version is named.
    expect(output).toContain('4.0.0');
    // The capability is named.
    expect(output).toContain('dns_registrar');
    // The provider is named so the operator knows where to look.
    expect(output).toContain('fake-namecheap');
    // Some kind of remediation is included.
    expect(output).toMatch(/Fix:|update|rebuild/i);
  }, 60_000);

  test('passes preflight (different surface, same check) for the same setup', async () => {
    seedProvider({
      providerModuleId: 'fake-namecheap',
      capabilityName: 'dns_registrar',
      capabilityVersion: '4.0.0',
      state: 'INSTALLED',
    });

    (await cli.run(`module import ${fixturePath}`)).expectSuccess();

    // --preflight runs the deploy-preflight service. It enforces the
    // same version check as the deploy gate; this test guards against
    // drift between the two surfaces.
    const result = await cli.run(`module deploy ${moduleId} --preflight`);
    expect(result.exitCode).not.toBe(0);

    const output = result.stdout + result.stderr;
    expect(output).toContain('dns_registrar');
    expect(output).toContain('5.0.0');
    expect(output).toContain('4.0.0');
  }, 60_000);
});
