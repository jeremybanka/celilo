/**
 * Integration test for deploy validation and interactive config
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { getDb } from '../../src/db/client';
import { containerServices } from '../../src/db/schema';
import { encryptSecret } from '../../src/secrets/encryption';
import { getOrCreateMasterKey } from '../../src/secrets/master-key';
import { runCli } from '../../src/test-utils/cli';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('Deploy Validation Integration', () => {
  let ctx: IntegrationTestContext;

  beforeAll(async () => {
    ctx = await setupIntegrationTest();

    // Set up test infrastructure for 'app' zone (homebridge uses this)
    const originalDbPath = process.env.CELILO_DB_PATH;
    process.env.CELILO_DB_PATH = ctx.dbPath;

    try {
      const db = getDb();
      const masterKey = await getOrCreateMasterKey();
      const encrypted = encryptSecret(JSON.stringify({ api_url: 'https://test' }), masterKey);

      await db.insert(containerServices).values({
        id: 'test-proxmox',
        serviceId: 'test-proxmox',
        name: 'Test Proxmox',
        providerName: 'proxmox',
        zones: ['app'],
        apiCredentialsEncrypted: JSON.stringify(encrypted),
        providerConfig: {
          default_target_node: 'pve',
          storage: 'local-lvm',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    } finally {
      if (originalDbPath) {
        process.env.CELILO_DB_PATH = originalDbPath;
      } else {
        process.env.CELILO_DB_PATH = undefined;
      }
    }
  });

  afterAll(async () => {
    await ctx.cleanup();
  });

  // Pre-stage 4 the deploy aborted with a "Missing required
  // configuration" error when --no-interactive was set. With the
  // bus-mediated interview, missing config produces
  // `config.required.*` events instead and the deploy waits for a
  // responder. Without one, the test would hang.
  //
  // TODO: rewrite using a programmatic bus responder fixture that
  // declines (or replies with an error) for missing-config events,
  // then assert the deploy fails with the expected error path.
  test.skip('should detect missing required variables before deploy', async () => {
    const importResult = runCli(ctx.cli, 'module import ../../modules/homebridge');
    expect(importResult).toContain('Successfully imported module');

    expect(() => {
      runCli(ctx.cli, 'module deploy homebridge');
    }).toThrow();
  });

  test('should allow deployment after configuring required variables', async () => {
    // Import module (or use existing one from previous test)
    try {
      runCli(ctx.cli, 'module import ../../modules/homebridge');
    } catch (error) {
      // Module may already exist from previous test, that's OK
      if (!(error as Error).message.includes('already exists')) {
        throw error;
      }
    }

    // Configure required variables for homebridge
    // Note: vmid, target_ip, gateway, vlan are auto-allocated in Phase 0 Part 4
    runCli(ctx.cli, 'module config set homebridge target_node pve');
    runCli(ctx.cli, 'module config set homebridge hostname homebridge-test');
    runCli(ctx.cli, 'module config set homebridge bridge_name "Test Bridge"');
    runCli(ctx.cli, 'module config set homebridge bridge_username "CC:22:3D:E3:CE:30"');
    runCli(ctx.cli, 'module config set homebridge bridge_pin "031-45-154"');

    // This should pass validation and attempt generation
    // (Will likely fail at generation due to missing Terraform/Ansible, but validation passes)
    try {
      runCli(ctx.cli, 'module deploy homebridge');
    } catch (error) {
      const message = (error as Error).message;
      // Should not complain about missing config - may fail at generation but that's OK
      expect(message).not.toContain('Missing required configuration');
      expect(message).not.toContain('Missing required variables');
    }
  });
});
