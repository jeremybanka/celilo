/**
 * Command Completion Coverage Tests
 *
 * Ensures that 100% of CLI commands have working completions.
 * Every command in the registry must appear in completion output.
 */

import { describe, expect, test } from 'bun:test';
import { COMMANDS } from '@/cli/command-registry';
import { discoverCommands } from '@/cli/command-tree-parser';
import { getCompletions } from './harness';

describe('Top-level command coverage', () => {
  test('all registered commands appear in top-level completions', () => {
    const completions = getCompletions(['cele2e']);
    const missing = COMMANDS.map((c) => c.name).filter((name) => !completions.includes(name));
    expect(missing).toEqual([]);
  });

  test('empty context returns all top-level commands', () => {
    const completions = getCompletions([]);
    expect(completions.length).toBeGreaterThan(0);
    expect(completions).toContain('run');
    expect(completions).toContain('build-infra');
  });
});

describe('Subcommand coverage', () => {
  test('every command with subcommands has 100% completion coverage', () => {
    const failures: string[] = [];

    for (const cmd of COMMANDS) {
      if (!cmd.subcommands || cmd.subcommands.length === 0) continue;

      const expected = cmd.subcommands.map((s) => s.name);
      const completions = getCompletions(['cele2e', cmd.name]);
      const missing = expected.filter((sub) => !completions.includes(sub));

      if (missing.length > 0) {
        failures.push(`${cmd.name}: missing completions for [${missing.join(', ')}]`);
      }
    }

    expect(failures).toEqual([]);
  });

  test('completion subcommands are complete', () => {
    const completions = getCompletions(['cele2e', 'completion']);
    expect(completions).toContain('zsh');
    expect(completions).toContain('bash');
  });
});

describe('Flag coverage', () => {
  test('run command completes all flags', () => {
    const completions = getCompletions(['cele2e', 'run']);
    expect(completions).toContain('--keep');
    expect(completions).toContain('--reuse');
    expect(completions).toContain('--live');
    expect(completions).toContain('--published');
  });

  test('down command completes all flags', () => {
    const completions = getCompletions(['cele2e', 'down']);
    expect(completions).toContain('--keep');
    expect(completions).toContain('--all');
  });

  test('build-infra command completes --save flag', () => {
    const completions = getCompletions(['cele2e', 'build-infra']);
    expect(completions).toContain('--save');
  });
});

describe('Registry cross-reference', () => {
  test('all registry subcommands have completions', () => {
    const failures: string[] = [];

    for (const cmd of COMMANDS) {
      if (!cmd.subcommands || cmd.subcommands.length === 0) continue;

      const registryNames = cmd.subcommands.map((s) => s.name);
      const completions = getCompletions(['cele2e', cmd.name]);
      const missing = registryNames.filter((sub) => !completions.includes(sub));

      if (missing.length > 0) {
        failures.push(
          `${cmd.name}: registry has subcommands [${missing.join(', ')}] but completions don't include them`,
        );
      }
    }

    expect(failures).toEqual([]);
  });
});

describe('Help ↔ registry cross-reference', () => {
  test('all commands in --help appear in registry', () => {
    const tree = discoverCommands();
    const helpCommands = Array.from(tree.keys());
    const registryNames = new Set(COMMANDS.map((c) => c.name));
    const missingFromRegistry = helpCommands.filter((cmd) => !registryNames.has(cmd));
    expect(missingFromRegistry).toEqual([]);
  });

  test('all registry commands appear in --help', () => {
    const tree = discoverCommands();
    const helpCommands = new Set(tree.keys());
    const missingFromHelp = COMMANDS.map((c) => c.name).filter((name) => !helpCommands.has(name));
    expect(missingFromHelp).toEqual([]);
  });

  // Note: cele2e has no per-command --help pages, so subcommand discovery
  // from help output is not applicable. Subcommand coverage is tested via
  // the completion tests in the 'Subcommand coverage' describe block above.
});

describe('Edge cases', () => {
  test('unknown command returns no completions', () => {
    const completions = getCompletions(['cele2e', 'nonexistent']);
    expect(completions).toEqual([]);
  });

  test('partial word matching at top level', () => {
    const completions = getCompletions(['cele2e', 'bu'], true);
    expect(completions).toContain('build-infra');
    expect(completions).not.toContain('run');
  });

  test('partial matching for completion subcommands', () => {
    const completions = getCompletions(['cele2e', 'completion', 'z'], true);
    expect(completions).toContain('zsh');
    expect(completions).not.toContain('bash');
  });
});
