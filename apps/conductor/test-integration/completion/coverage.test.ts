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
import { COMMANDS } from '@/cli/command-registry';
import { getDb } from '@/db/client';
import { containerServices } from '@/db/schema';
import { machines } from '@/db/schema';
import { modules } from '@/db/schema';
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
    test('every command with subcommands has 100% completion coverage', async () => {
      const tree = await parser.discover();
      const failures: string[] = [];

      for (const [cmdName, cmdNode] of tree) {
        // Skip commands that have no subcommands
        if (cmdNode.subcommands.length === 0) {
          continue;
        }

        const expected = cmdNode.subcommands.map((s) => s.name);
        const completions = await harness.getCompletions(['conductor', cmdName]);
        const missing = expected.filter((sub) => !completions.includes(sub));

        if (missing.length > 0) {
          failures.push(`${cmdName}: missing completions for [${missing.join(', ')}]`);
        }
      }

      expect(failures).toEqual([]);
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

    test('module remove completes with module IDs', async () => {
      const db = getDb();

      // Add test module
      await db.insert(modules).values({
        id: 'test-completion-module',
        name: 'Test Module',
        version: '1.0.0',
        sourcePath: '/tmp/test-module',
        manifestData: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const completions = await harness.getCompletions([
        'conductor',
        'module',
        'remove',
      ]);

      expect(completions).toContain('test-completion-module');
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

  describe('Registry cross-reference', () => {
    test('all commands in registry appear in help output', async () => {
      // COMMANDS registry is the source of truth.
      // Every command there must also appear in --help output.
      // This catches commands added to the router but missing from help text.
      const tree = await parser.discover();
      const helpCommands = Array.from(tree.keys());
      const registryCommands = COMMANDS.map((c) => c.name);

      const missingFromHelp = registryCommands.filter(
        (cmd) => !helpCommands.includes(cmd),
      );

      if (missingFromHelp.length > 0) {
        expect.fail(
          `Commands in registry but missing from --help output: ${missingFromHelp.join(', ')}\n` +
            'Add these to the help text in index.ts or remove from command-registry.ts',
        );
      }
    });

    test('all commands in help output appear in registry', async () => {
      // Reverse check: commands in help but not in registry
      // means completions may be generated from help but not from registry
      const tree = await parser.discover();
      const helpCommands = Array.from(tree.keys());
      const registryCommands = COMMANDS.map((c) => c.name);

      const missingFromRegistry = helpCommands.filter(
        (cmd) => !registryCommands.includes(cmd),
      );

      if (missingFromRegistry.length > 0) {
        expect.fail(
          `Commands in --help but missing from command-registry.ts: ${missingFromRegistry.join(', ')}\n` +
            'Add these to COMMANDS in command-registry.ts',
        );
      }
    });

    test('all help-discovered subcommands appear in registry', async () => {
      // Reverse check at the subcommand level: subcommands in --help but not
      // in the registry mean the registry is out of sync (e.g. earmark was
      // routed in index.ts but never added to command-registry.ts).
      const tree = await parser.discover();
      const failures: string[] = [];

      for (const [cmdName, cmdNode] of tree) {
        if (cmdNode.subcommands.length === 0) continue;

        const registryCmd = COMMANDS.find((c) => c.name === cmdName);
        if (!registryCmd?.subcommands) {
          failures.push(
            `${cmdName}: has subcommands in --help [${cmdNode.subcommands.map((s) => s.name).join(', ')}] but no subcommands in registry`,
          );
          continue;
        }

        const registryNames = new Set(registryCmd.subcommands.map((s) => s.name));
        const missing = cmdNode.subcommands
          .map((s) => s.name)
          .filter((name) => !registryNames.has(name));

        if (missing.length > 0) {
          failures.push(
            `${cmdName}: subcommands [${missing.join(', ')}] found in --help but missing from command-registry.ts`,
          );
        }
      }

      expect(failures).toEqual([]);
    });

    test('all registry subcommands have completions', async () => {
      // For each command with subcommands in the registry, verify completions exist
      const failures: string[] = [];

      for (const cmd of COMMANDS) {
        if (!cmd.subcommands || cmd.subcommands.length === 0) continue;

        const registrySubcommands = cmd.subcommands.map((s) => s.name);
        const completions = await harness.getCompletions(['conductor', cmd.name]);
        const missing = registrySubcommands.filter((sub) => !completions.includes(sub));

        if (missing.length > 0) {
          failures.push(
            `${cmd.name}: registry has subcommands [${missing.join(', ')}] but completions don't include them`,
          );
        }
      }

      expect(failures).toEqual([]);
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

      // Should NOT contain commands that don't start with 'se'
      expect(completions).not.toContain('module');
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

    test('partial matching for module subcommands', async () => {
      const completions = await harness.getCompletions(
        ['conductor', 'module', 'rem'],
        true,
      );

      expect(completions).toContain('remove');
      expect(completions).not.toContain('import');
      expect(completions).not.toContain('list');
    });
  });
});
