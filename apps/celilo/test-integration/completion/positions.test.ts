/**
 * Completion Position Correctness Tests
 *
 * Ensures that completions appear at the correct word positions in the command line.
 * Tests that completions stop at the right place and handle invalid positions gracefully.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { getDb } from '@/db/client';
import { containerServices } from '@/db/schema';
import { machines } from '@/db/schema';
import { modules } from '@/db/schema';
import { CLIContext } from '@/test-utils/cli-context';
import { CompletionHarness } from '@/test-utils/completion-harness';
import type { IntegrationTestContext } from '@/test-utils/integration';
import { setupIntegrationTest } from '@/test-utils/integration';

describe('Completion Position Correctness', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  let harness: CompletionHarness;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
    cli = await CLIContext.create('src/cli/index.ts', {
      CELILO_DB_PATH: ctx.dbPath,
      CELILO_DATA_DIR: ctx.dataDir,
    });
    harness = new CompletionHarness(cli);

    // Set env vars for getDb() calls in this process
    process.env.CELILO_DB_PATH = ctx.dbPath;
    process.env.CELILO_DATA_DIR = ctx.dataDir;
  });

  afterEach(async () => {
    await cli.dispose();
    await ctx.cleanup();
  });

  describe('Top-level command position (position 1)', () => {
    test('completes top-level commands at position 1', async () => {
      const completions = await harness.getCompletions(['celilo']);

      expect(completions).toContain('module');
      expect(completions).toContain('service');
      expect(completions).toContain('machine');
      expect(completions).toContain('system');
    });

    test('completes commands when given empty context', async () => {
      // When no words are provided, completion function returns top-level commands
      // This matches shell behavior where typing '<TAB>' with no context shows available commands
      const completions = await harness.getCompletions([]);
      expect(completions.length).toBeGreaterThan(0);
      expect(completions).toContain('module');
      expect(completions).toContain('service');
    });
  });

  describe('Subcommand position (position 2)', () => {
    test('module subcommands at position 2', async () => {
      const completions = await harness.getCompletions(['celilo', 'module']);

      expect(completions).toContain('import');
      expect(completions).toContain('list');
      expect(completions).toContain('config');
      expect(completions).toContain('remove');
    });

    test('service subcommands at position 2', async () => {
      const completions = await harness.getCompletions(['celilo', 'service']);

      expect(completions).toContain('add');
      expect(completions).toContain('list');
      expect(completions).toContain('verify');
      expect(completions).toContain('remove');
    });

    test('machine subcommands at position 2', async () => {
      const completions = await harness.getCompletions(['celilo', 'machine']);

      expect(completions).toContain('add');
      expect(completions).toContain('list');
      expect(completions).toContain('status');
      expect(completions).toContain('remove');
    });

    test('invalid command at position 1 returns no subcommands', async () => {
      await harness.expectNoCompletions(['celilo', 'invalid']);
    });
  });

  describe('Argument position (position 3)', () => {
    test('service verify completes service IDs at position 3', async () => {
      const db = getDb();

      await db.insert(containerServices).values({
        id: 'pos-test-id',
        serviceId: 'pos-test-service',
        name: 'Position Test Service',
        providerName: 'proxmox',
        zones: ['internal'],
        apiCredentialsEncrypted: '{}',
        providerConfig: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const completions = await harness.getCompletions(['celilo', 'service', 'verify']);

      expect(completions).toContain('pos-test-service');
    });

    test('service remove completes service IDs at position 3', async () => {
      const db = getDb();

      await db.insert(containerServices).values({
        id: 'pos-remove-id',
        serviceId: 'pos-remove-service',
        name: 'Remove Test Service',
        providerName: 'proxmox',
        zones: ['internal'],
        apiCredentialsEncrypted: '{}',
        providerConfig: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const completions = await harness.getCompletions(['celilo', 'service', 'remove']);

      expect(completions).toContain('pos-remove-service');
    });

    test('module remove completes module IDs at position 3', async () => {
      const db = getDb();

      await db.insert(modules).values({
        id: 'pos-test-module',
        name: 'Position Test Module',
        version: '1.0.0',
        sourcePath: '/tmp/pos-test',
        manifestData: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const completions = await harness.getCompletions(['celilo', 'module', 'remove']);

      expect(completions).toContain('pos-test-module');
    });

    test('machine remove completes hostnames at position 3', async () => {
      const db = getDb();

      await db.insert(machines).values({
        id: 'pos-machine-id',
        hostname: 'pos-test-host',
        ipAddress: '192.168.1.200',
        sshUser: 'root',
        sshKeyPath: '/path/to/key',
        sshKeyEncrypted: 'encrypted-key-data',
        zone: 'internal',
        hardware: 'raspberry-pi',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const completions = await harness.getCompletions(['celilo', 'machine', 'remove']);

      expect(completions).toContain('pos-test-host');
    });

    test('service add completes providers at position 3', async () => {
      const completions = await harness.getCompletions(['celilo', 'service', 'add']);

      expect(completions).toContain('proxmox');
      expect(completions).toContain('digitalocean');
    });
  });

  describe('Position boundary tests', () => {
    test('no completions after final required argument', async () => {
      const db = getDb();

      await db.insert(containerServices).values({
        id: 'boundary-test-id',
        serviceId: 'boundary-test-service',
        name: 'Boundary Test Service',
        providerName: 'proxmox',
        zones: ['internal'],
        apiCredentialsEncrypted: '{}',
        providerConfig: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // After providing the service ID, there should be no more completions
      await harness.expectNoCompletions([
        'celilo',
        'service',
        'verify',
        'boundary-test-service',
      ]);
    });

    test('no completions for service list (takes no args)', async () => {
      await harness.expectNoCompletions(['celilo', 'service', 'list', '']);
    });

    test('no completions at excessive position', async () => {
      await harness.expectNoCompletions([
        'celilo',
        'service',
        'verify',
        'service-id',
        'extra',
        'args',
      ]);
    });
  });

  describe('Invalid position handling', () => {
    test('invalid subcommand returns no completions at position 3', async () => {
      await harness.expectNoCompletions(['celilo', 'service', 'invalid-subcommand']);
    });

    test('invalid command path returns no completions', async () => {
      await harness.expectNoCompletions(['celilo', 'notacommand', 'also-invalid']);
    });
  });

  describe('Multi-word position tests', () => {
    test('module config command at position 2', async () => {
      const completions = await harness.getCompletions(['celilo', 'module']);

      // 'config' should be a standalone subcommand
      expect(completions).toContain('config');
    });

    test('system subcommands at position 2', async () => {
      const completions = await harness.getCompletions(['celilo', 'system']);

      // Should include all system subcommands
      expect(completions.length).toBeGreaterThan(0);
    });
  });

  describe('Position consistency across commands', () => {
    test('all commands that take IDs complete at position 3', async () => {
      const db = getDb();

      // Add test data
      await db.insert(containerServices).values({
        id: 'consistency-service',
        serviceId: 'consistency-service-id',
        name: 'Consistency Service',
        providerName: 'proxmox',
        zones: ['internal'],
        apiCredentialsEncrypted: '{}',
        providerConfig: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await db.insert(modules).values({
        id: 'consistency-module',
        name: 'Consistency Module',
        version: '1.0.0',
        sourcePath: '/tmp/consistency',
        manifestData: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await db.insert(machines).values({
        id: 'consistency-machine',
        hostname: 'consistency-host',
        ipAddress: '192.168.1.250',
        sshUser: 'root',
        sshKeyPath: '/path/to/key',
        sshKeyEncrypted: 'encrypted-key-data',
        zone: 'internal',
        hardware: 'raspberry-pi',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // All these commands should complete at position 3
      const serviceCompletions = await harness.getCompletions(['celilo', 'service', 'verify']);
      expect(serviceCompletions).toContain('consistency-service-id');

      const moduleCompletions = await harness.getCompletions(['celilo', 'module', 'remove']);
      expect(moduleCompletions).toContain('consistency-module');

      const machineCompletions = await harness.getCompletions(['celilo', 'machine', 'remove']);
      expect(machineCompletions).toContain('consistency-host');
    });
  });
});
