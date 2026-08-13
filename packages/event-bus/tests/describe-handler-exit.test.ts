/**
 * The exit-code translation a killed handler is reported through.
 *
 * The case that matters is 137. celilo#685 was twenty consecutive OOM kills
 * reported as `handler exited with code 137`, which is true, carries no
 * information, and is why the failure read as a mystery for a day.
 */

import { describe, expect, test } from 'bun:test';
import { describeHandlerExit } from '../src/dispatcher';

describe('describeHandlerExit', () => {
  test('names SIGKILL and points at the OOM killer', () => {
    const message = describeHandlerExit(137, null);
    expect(message).toContain('SIGKILL');
    expect(message).toContain('137');
    expect(message).toContain('OOM');
  });

  test('translates a signal reported as signalCode with a null exit code', () => {
    // Bun reports a signal death this way depending on how the process was
    // spawned; celilo#685 was observed in the 128+signal shape instead, so
    // both have to work or the translation covers only half the cases.
    const message = describeHandlerExit(null, 'SIGKILL');
    expect(message).toContain('SIGKILL');
    expect(message).toContain('OOM');
    expect(message).not.toContain('null');
  });

  test('leaves an ordinary non-zero exit alone', () => {
    expect(describeHandlerExit(1, null)).toBe('handler exited with code 1');
  });

  test('does not claim an ordinary exit code is a signal', () => {
    // 137 is 128+9; 37 is just 37. Translating by number alone would be a
    // plausible way to get this wrong.
    expect(describeHandlerExit(37, null)).toBe('handler exited with code 37');
  });

  test('names a signal it has no hint for rather than staying silent', () => {
    const message = describeHandlerExit(143, null);
    expect(message).toContain('SIGTERM');
  });
});
