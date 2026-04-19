/**
 * Completion test harness for cele2e.
 * Invokes the CLI with --get-completions and parses the output.
 */

import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect } from 'bun:test';

const CLI = resolve(import.meta.dir, '../../src/cli/index.ts');

export function getCompletions(words: string[], partial = false): string[] {
  const currentIndex = partial && words.length > 0 ? words.length - 1 : words.length;
  try {
    const result = execSync(
      `bun ${CLI} --get-completions ${words.map((w) => JSON.stringify(w)).join(' ')} ${currentIndex}`,
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return result.split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

export function expectCompletionsInclude(words: string[], expected: string[]): void {
  const actual = getCompletions(words);
  for (const exp of expected) {
    expect(actual).toContain(exp);
  }
}

export function expectNoCompletions(words: string[]): void {
  const actual = getCompletions(words);
  expect(actual).toEqual([]);
}
