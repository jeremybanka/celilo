/**
 * Colour gating (celilo#699).
 *
 * The constants used to be unconditional escape sequences, so every consumer
 * emitted colour into pipes and files as well as terminals and callers stripped
 * it back out downstream — the `sed 's/\x1b\[[0-9;]*m//g'` that CLAUDE.md
 * documented as the way to read `celilo events tail` (celilo#698).
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { colorEnabled, colors, paint } from './colors';

const originalNoColor = process.env.NO_COLOR;
const originalForceColor = process.env.FORCE_COLOR;
const originalIsTTY = process.stderr.isTTY;

function setEnv(name: 'NO_COLOR' | 'FORCE_COLOR', value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  setEnv('NO_COLOR', originalNoColor);
  setEnv('FORCE_COLOR', originalForceColor);
  process.stderr.isTTY = originalIsTTY;
});

describe('colorEnabled', () => {
  test('is off when stderr is not a terminal', () => {
    setEnv('NO_COLOR', undefined);
    setEnv('FORCE_COLOR', undefined);
    process.stderr.isTTY = false;
    expect(colorEnabled()).toBe(false);
  });

  test('is on when stderr is a terminal', () => {
    setEnv('NO_COLOR', undefined);
    setEnv('FORCE_COLOR', undefined);
    process.stderr.isTTY = true;
    expect(colorEnabled()).toBe(true);
  });

  test('NO_COLOR wins over a terminal', () => {
    setEnv('NO_COLOR', '1');
    setEnv('FORCE_COLOR', undefined);
    process.stderr.isTTY = true;
    expect(colorEnabled()).toBe(false);
  });

  test('NO_COLOR wins over FORCE_COLOR', () => {
    // https://no-color.org — the user's opt-out is not overridable by a
    // program that would rather have colour.
    setEnv('NO_COLOR', '1');
    setEnv('FORCE_COLOR', '1');
    expect(colorEnabled()).toBe(false);
  });

  test('an empty NO_COLOR is not an opt-out', () => {
    setEnv('NO_COLOR', '');
    setEnv('FORCE_COLOR', undefined);
    process.stderr.isTTY = true;
    expect(colorEnabled()).toBe(true);
  });

  test('FORCE_COLOR turns colour on without a terminal', () => {
    setEnv('NO_COLOR', undefined);
    setEnv('FORCE_COLOR', '1');
    process.stderr.isTTY = false;
    expect(colorEnabled()).toBe(true);
  });

  test('FORCE_COLOR=0 does not force colour on', () => {
    setEnv('NO_COLOR', undefined);
    setEnv('FORCE_COLOR', '0');
    process.stderr.isTTY = false;
    expect(colorEnabled()).toBe(false);
  });
});

describe('emitted sequences', () => {
  test('the constants are empty strings when colour is off', () => {
    setEnv('NO_COLOR', '1');
    // Interpolating these into a template must produce clean text, not the
    // literal word "undefined" and not an escape code.
    expect(`${colors.green}ok${colors.reset}`).toBe('ok');
    expect(`${colors.dim}${colors.bold}${colors.red}${colors.yellow}${colors.cyan}`).toBe('');
  });

  test('the constants carry escapes when colour is on', () => {
    setEnv('NO_COLOR', undefined);
    setEnv('FORCE_COLOR', '1');
    expect(`${colors.green}ok${colors.reset}`).toBe('\x1b[32mok\x1b[0m');
  });

  test('paint wraps only when colour is on', () => {
    setEnv('NO_COLOR', undefined);
    setEnv('FORCE_COLOR', '1');
    expect(paint('\x1b[31m', 'bad')).toBe('\x1b[31mbad\x1b[0m');

    setEnv('NO_COLOR', '1');
    expect(paint('\x1b[31m', 'bad')).toBe('bad');
  });
});
