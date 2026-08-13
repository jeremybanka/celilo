/**
 * Completion Position Correctness Tests
 *
 * Ensures completions appear at the correct word positions.
 */

import { describe, expect, test } from 'bun:test';
import { expectNoCompletions, getCompletions } from './harness';

describe('Top-level position (position 1)', () => {
  test('completes top-level commands after cele2e', () => {
    const completions = getCompletions(['cele2e']);
    expect(completions).toContain('run');
    expect(completions).toContain('up');
    expect(completions).toContain('down');
    expect(completions).toContain('build-infra');
    expect(completions).toContain('shell');
    expect(completions).toContain('status');
    expect(completions).toContain('load');
    expect(completions).toContain('scaffold');
    expect(completions).toContain('completion');
  });
});

describe('Subcommand / flag position (position 2)', () => {
  test('up: offers preset flags', () => {
    const completions = getCompletions(['cele2e', 'up']);
    expect(completions).toContain('--caddy');
    expect(completions).toContain('--full-stack');
    expect(completions).toContain('--infrastructure');
  });

  test('completion: offers shell names', () => {
    const completions = getCompletions(['cele2e', 'completion']);
    expect(completions).toContain('zsh');
    expect(completions).toContain('bash');
  });

  test('run: offers flags at position 2', () => {
    const completions = getCompletions(['cele2e', 'run']);
    expect(completions).toContain('--keep');
    expect(completions).toContain('--reuse');
  });

  test('down: offers flags at position 2', () => {
    const completions = getCompletions(['cele2e', 'down']);
    expect(completions).toContain('--keep');
    expect(completions).toContain('--all');
  });

  test('build-infra: offers --save at position 2', () => {
    const completions = getCompletions(['cele2e', 'build-infra']);
    expect(completions).toContain('--save');
  });

  test('shell: no subcommand completions (takes free-form container name)', () => {
    // shell takes an optional free-form container name — no static completions
    const completions = getCompletions(['cele2e', 'shell']);
    expect(completions).toEqual([]);
  });

  // status/doctor/last are read-only reporters whose one flag is --json. The
  // registry always declared it for `status`; completion did not offer it, and
  // this test encoded that gap rather than the intent.
  test.each(['status', 'doctor', 'last'])('%s: offers --json at position 2', (command) => {
    expect(getCompletions(['cele2e', command])).toEqual(['--json']);
  });

  test('load: no subcommand completions', () => {
    expectNoCompletions(['cele2e', 'load']);
  });

  test('scaffold: no subcommand completions (takes free-form name)', () => {
    expectNoCompletions(['cele2e', 'scaffold']);
  });
});

describe('Flag deduplication', () => {
  test('run: already-used flags are excluded', () => {
    const completions = getCompletions(['cele2e', 'run', '--keep']);
    expect(completions).not.toContain('--keep');
    expect(completions).toContain('--reuse');
  });

  test('down: already-used flags are excluded', () => {
    const completions = getCompletions(['cele2e', 'down', '--keep']);
    expect(completions).not.toContain('--keep');
    expect(completions).toContain('--all');
  });

  test('build-infra: --save excluded when already present', () => {
    const completions = getCompletions(['cele2e', 'build-infra', '--save']);
    expect(completions).not.toContain('--save');
  });
});

describe('Invalid / boundary positions', () => {
  test('unknown command returns no completions', () => {
    expectNoCompletions(['cele2e', 'notacommand']);
  });

  test('completion after final positional arg returns nothing', () => {
    // cele2e completion zsh — no more args expected
    expectNoCompletions(['cele2e', 'completion', 'zsh']);
  });
});
