/**
 * Tests for Completion Harness
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { CLIContext } from './cli-context';
import { CompletionHarness } from './completion-harness';
import type { IntegrationTestContext } from './integration';
import { setupIntegrationTest } from './integration';

describe('CompletionHarness', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  let harness: CompletionHarness;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
    cli = await CLIContext.create('src/cli/index.ts', {
      CONDUCTOR_DB_PATH: ctx.dbPath,
      CONDUCTOR_DATA_DIR: ctx.dataDir,
    });
    harness = new CompletionHarness(ctx.cli);
  });

  afterEach(async () => {
    await cli.dispose();
    await ctx.cleanup();
  });

  describe('getCompletions', () => {
    test('returns top-level commands', async () => {
      const completions = await harness.getCompletions(['conductor']);

      expect(completions).toContain('module');
      expect(completions).toContain('service');
      expect(completions).toContain('machine');
    });

    test('returns subcommands for service', async () => {
      const completions = await harness.getCompletions(['conductor', 'service']);

      expect(completions).toContain('add');
      expect(completions).toContain('list');
      expect(completions).toContain('verify');
      expect(completions).toContain('remove');
    });

    test('returns subcommands for module', async () => {
      const completions = await harness.getCompletions(['conductor', 'module']);

      expect(completions).toContain('import');
      expect(completions).toContain('list');
      expect(completions).toContain('config');
      expect(completions).toContain('remove');
    });

    test('returns empty array for invalid command', async () => {
      const completions = await harness.getCompletions(['conductor', 'invalid']);

      expect(completions).toEqual([]);
    });

    test('returns empty array for too many args', async () => {
      const completions = await harness.getCompletions(['conductor', 'service', 'list', 'extra']);

      expect(completions).toEqual([]);
    });

    test('supports partial word matching with partial=true', async () => {
      // Without partial flag: completes AFTER 'service' (all subcommands)
      const afterCompletions = await harness.getCompletions(['conductor', 'service']);
      expect(afterCompletions).toContain('add');
      expect(afterCompletions).toContain('list');

      // With partial=true: completes 'se' itself (prefix matching commands)
      const partialCompletions = await harness.getCompletions(['conductor', 'se'], true);
      expect(partialCompletions).toContain('service');
      expect(partialCompletions).toContain('secret');
      expect(partialCompletions).not.toContain('module');
    });
  });

  describe('expectCompletionsInclude', () => {
    test('passes when all expected values are present', async () => {
      await harness.expectCompletionsInclude(['conductor', 'service'], ['add', 'list']);
    });

    test('fails when expected value is missing', async () => {
      await expect(
        harness.expectCompletionsInclude(['conductor', 'service'], ['nonexistent']),
      ).rejects.toThrow();
    });
  });

  describe('expectCompletionsExact', () => {
    test('passes when completions match exactly', async () => {
      const completions = await harness.getCompletions(['conductor', 'service']);
      await harness.expectCompletionsExact(['conductor', 'service'], completions);
    });

    test('fails when completions do not match', async () => {
      await expect(
        harness.expectCompletionsExact(['conductor', 'service'], ['add']),
      ).rejects.toThrow();
    });
  });

  describe('expectNoCompletions', () => {
    test('passes when no completions are returned', async () => {
      await harness.expectNoCompletions(['conductor', 'invalid']);
    });

    test('fails when completions are returned', async () => {
      await expect(harness.expectNoCompletions(['conductor', 'service'])).rejects.toThrow();
    });
  });

  describe('expectSomeCompletions', () => {
    test('passes when completions are returned', async () => {
      await harness.expectSomeCompletions(['conductor']);
    });

    test('fails when no completions are returned', async () => {
      await expect(harness.expectSomeCompletions(['conductor', 'invalid'])).rejects.toThrow();
    });
  });
});
