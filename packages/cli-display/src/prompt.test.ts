/**
 * Unit tests for the prompt primitives that replaced `@clack/prompts`
 * (celilo#699).
 *
 * The interactive rendering itself is exercised by driving each widget under a
 * real PTY, which is not something a unit test can do. What is pinned here is
 * the behaviour that is decidable without a terminal, and where the bugs
 * actually were: keystroke tokenization, and the refusal to read a non-TTY
 * stdin.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { CANCEL, PromptUnavailableError, isCancel, isInteractive, text, tokenize } from './prompt';

describe('tokenize', () => {
  test('splits a chunk into one token per keystroke', () => {
    // The bug this exists for: `stdin` delivers a paste as ONE chunk, and
    // treating the chunk as a single key made `homebridge\r` insert the
    // carriage return as text instead of submitting.
    expect(tokenize('homebridge\r')).toEqual([
      'h',
      'o',
      'm',
      'e',
      'b',
      'r',
      'i',
      'd',
      'g',
      'e',
      '\r',
    ]);
  });

  test('keeps an escape sequence whole', () => {
    expect(tokenize('\x1b[A')).toEqual(['\x1b[A']);
    expect(tokenize('\x1b[3~')).toEqual(['\x1b[3~']);
    expect(tokenize('\x1bOF')).toEqual(['\x1bOF']);
  });

  test('separates several arrow presses arriving in one chunk', () => {
    expect(tokenize('\x1b[B\x1b[B\x1b[A')).toEqual(['\x1b[B', '\x1b[B', '\x1b[A']);
  });

  test('mixes text, escape sequences and control characters', () => {
    expect(tokenize('ab\x1b[Dc\r')).toEqual(['a', 'b', '\x1b[D', 'c', '\r']);
  });

  test('does not split a multi-byte character', () => {
    // Splitting by UTF-16 code unit would break the emoji into surrogate
    // halves and insert two broken characters.
    expect(tokenize('é😀')).toEqual(['é', '😀']);
  });

  test('a lone escape stays a single token', () => {
    expect(tokenize('\x1b')).toEqual(['\x1b']);
  });
});

describe('isCancel', () => {
  test('recognises the cancel sentinel and nothing else', () => {
    expect(isCancel(CANCEL)).toBe(true);
    expect(isCancel('')).toBe(false);
    expect(isCancel(undefined)).toBe(false);
    expect(isCancel(null)).toBe(false);
    expect(isCancel(Symbol('cancel'))).toBe(false);
  });
});

describe('non-interactive stdin', () => {
  const originalStdin = process.stdin.isTTY;
  const originalStderr = process.stderr.isTTY;

  afterEach(() => {
    process.stdin.isTTY = originalStdin;
    process.stderr.isTTY = originalStderr;
  });

  test('isInteractive requires both a keyboard and a terminal to draw on', () => {
    process.stdin.isTTY = true;
    process.stderr.isTTY = true;
    expect(isInteractive()).toBe(true);

    process.stdin.isTTY = false;
    expect(isInteractive()).toBe(false);

    process.stdin.isTTY = true;
    process.stderr.isTTY = false;
    expect(isInteractive()).toBe(false);
  });

  test('a prompt on a non-TTY throws instead of hanging or defaulting', async () => {
    process.stdin.isTTY = false;

    // Two distinct old failures, both fixed by refusing outright: clack HUNG
    // waiting on a pipe (commands/module-remove.ts carried a workaround), and
    // when a newline did arrive it submitted the default as though a human had
    // chosen it — which is how a rollout reported "operator declined" for an
    // update nobody was asked about.
    await expect(text({ message: 'Machine hostname:', defaultValue: 'iot' })).rejects.toThrow(
      PromptUnavailableError,
    );
  });

  test('the refusal names the question and an actionable way out', async () => {
    process.stdin.isTTY = false;

    await expect(text({ message: 'Machine hostname:' })).rejects.toThrow(/Machine hostname:/);
    await expect(text({ message: 'Machine hostname:' })).rejects.toThrow(/events reply/);
  });
});
