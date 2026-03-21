/**
 * Command Completion Coverage Tests
 *
 * Ensures that 100% of CLI commands have working completions.
 * Uses CommandTreeParser to discover commands and CompletionHarness to test them.
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { IntegrationTestContext } from '@/test-utils/integration';
import { setupIntegrationTest } from '@/test-utils/integration';
import { CompletionHarness } from '@/test-utils/completion-harness';
import { CommandTreeParser } from '@/cli/command-tree-parser';
import { getDb } from '@/db/client';
import { containerServices } from '@/db/schema';
import { machines } from '@/db/schema';
import { plugins } from '@/db/schema';
import { CLIContext } from '@/test-utils/cli-context';

describe('Command Completion Coverage', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  let harness: CompletionHarness;
  let parser: CommandTreeParser;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
    cli = await CLIContext.create('src/cli/index.ts', {
      CONDUCTOR_DB_PATH: ctx.dbPath,
      CONDUCTOR_DATA_DIR: ctx.dataDir,
    });
    harness = new CompletionHarness(ctx.cli);
    parser = new CommandTreeParser(ctx.cli);

    // Set env vars for getDb() calls in this process
    process.env.CONDUCTOR_DB_PATH = ctx.dbPath;
    process.env.CONDUCTOR_DATA_DIR = ctx.dataDir;
  });

  afterEach(async () => {
    await cli.dispose();
    await ctx.cleanup();
  });

  describe('Top-level command coverage', () => {
    test('all top-level commands have completions', async () => {
      const tree = await parser.discover();
      const topLevel = Array.from(tree.keys());

      const completions = await harness.getCompletions(['conductor']);

      // Check that every discovered command appears in completions
      const missing = topLevel.filter((cmd) => !completions.includes(cmd));
      expect(missing).toEqual([]);
    });
  });

  describe('Subcommand coverage', () => {
    test('all plugin subcommands have completions', async () => {
      const tree = await parser.discover();
      const plugin = tree.get('plugin');
      expect(plugin).toBeDefined();

      const expected = plugin!.subcommands.map((s) => s.name);
      const completions = await harness.getCompletions(['conductor', 'plugin']);

      // Check that every discovered subcommand appears in completions
      const missing = expected.filter((cmd) => !completions.includes(cmd));
      expect(missing).toEqual([]);
    });

    test('all service subcommands have completions', async () => {
      const tree = await parser.discover();
      const service = tree.get('service');
      expect(service).toBeDefined();

      const expected = service!.subcommands.map((s) => s.name);
      const completions = await harness.getCompletions([
        'conductor',
        'service',
      ]);

      // Check that every discovered subcommand appears in completions
      const missing = expected.filter((cmd) => !completions.includes(cmd));
      expect(missing).toEqual([]);
    });

    test('all machine subcommands have completions', async () => {
      const tree = await parser.discover();
      const machine = tree.get('machine');
      expect(machine).toBeDefined();

      const expected = machine!.subcommands.map((s) => s.name);
      const completions = await harness.getCompletions([
        'conductor',
        'machine',
      ]);

      // Check that every discovered subcommand appears in completions
      const missing = expected.filter((cmd) => !completions.includes(cmd));
      expect(missing).toEqual([]);
    });

    test('all system subcommands have completions', async () => {
      const tree = await parser.discover();
      const system = tree.get('system');
      expect(system).toBeDefined();

      const expected = system!.subcommands.map((s) => s.name);
      const completions = await harness.getCompletions(['conductor', 'system']);

      // Check that every discovered subcommand appears in completions
      const missing = expected.filter((cmd) => !completions.includes(cmd));
      expect(missing).toEqual([]);
    });

    test('all secret subcommands have completions', async () => {
      const tree = await parser.discover();
      const secret = tree.get('secret');
      expect(secret).toBeDefined();

      const expected = secret!.subcommands.map((s) => s.name);
      const completions = await harness.getCompletions(['conductor', 'secret']);

      // Check that every discovered subcommand appears in completions
      const missing = expected.filter((cmd) => !completions.includes(cmd));
      expect(missing).toEqual([]);
    });
  });

  describe('Dynamic argument completion', () => {
    test('service verify completes with service IDs', async () => {
      const db = getDb();

      // Add test service
      await db.insert(containerServices).values({
        id: 'test-id',
        serviceId: 'test-service',
        name: 'Test Service',
        providerName: 'proxmox',
        zones: ['internal'],
        apiCredentialsEncrypted: '{}',
        providerConfig: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const completions = await harness.getCompletions([
        'conductor',
        'service',
        'verify',
      ]);

      expect(completions).toContain('test-service');
    });

    test('service remove completes with service IDs', async () => {
      const db = getDb();

      // Add test service
      await db.insert(containerServices).values({
        id: 'test-id-remove',
        serviceId: 'my-proxmox',
        name: 'My Proxmox',
        providerName: 'proxmox',
        zones: ['internal'],
        apiCredentialsEncrypted: '{}',
        providerConfig: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const completions = await harness.getCompletions([
        'conductor',
        'service',
        'remove',
      ]);

      expect(completions).toContain('my-proxmox');
    });

    test('plugin remove completes with plugin IDs', async () => {
      const db = getDb();

      // Add test plugin
      await db.insert(plugins).values({
        id: 'test-completion-plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        sourcePath: '/tmp/test-plugin',
        manifestData: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const completions = await harness.getCompletions([
        'conductor',
        'plugin',
        'remove',
      ]);

      expect(completions).toContain('test-completion-plugin');
    });

    test('machine remove completes with hostnames', async () => {
      const db = getDb();

      // Add test machine
      await db.insert(machines).values({
        id: 'test-completion-machine-id',
        hostname: 'test-completion-host',
        ipAddress: '192.168.1.100',
        sshUser: 'root',
        sshKeyPath: '/path/to/key',
        sshKeyEncrypted: 'encrypted-key-data',
        zone: 'internal',
        hardware: 'raspberry-pi',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const completions = await harness.getCompletions([
        'conductor',
        'machine',
        'remove',
      ]);

      expect(completions).toContain('test-completion-host');
    });
  });

  describe('Edge cases', () => {
    test('invalid command returns empty completions', async () => {
      await harness.expectNoCompletions(['conductor', 'nonexistent']);
    });

    test('too many arguments returns empty completions', async () => {
      await harness.expectNoCompletions([
        'conductor',
        'service',
        'list',
        'extra',
      ]);
    });

    test('partial word matching works', async () => {
      // Test completing a partial word (prefix matching)
      const completions = await harness.getCompletions(['conductor', 'se'], true);

      // Should suggest commands starting with 'se'
      expect(completions).toContain('service');
      expect(completions).toContain('secret');

      // Should NOT contain commands that don't start with 'se'
      expect(completions).not.toContain('plugin');
      expect(completions).not.toContain('machine');
    });

    test('partial matching for subcommands', async () => {
      // Test completing partial subcommand
      const completions = await harness.getCompletions(
        ['conductor', 'service', 'ver'],
        true,
      );

      expect(completions).toContain('verify');
      expect(completions).not.toContain('add');
      expect(completions).not.toContain('list');
    });

    test('partial matching for plugin subcommands', async () => {
      const completions = await harness.getCompletions(
        ['conductor', 'plugin', 'rem'],
        true,
      );

      expect(completions).toContain('remove');
      expect(completions).not.toContain('import');
      expect(completions).not.toContain('list');
    });
  });
});
