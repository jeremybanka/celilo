import { describe, expect, it } from 'bun:test';
import { describeError, serializeError } from '../src/serialize';

describe('serializeError', () => {
  it('keeps an Error message and stack', () => {
    const stored = JSON.parse(serializeError(new Error('boom')));
    expect(stored.message).toBe('boom');
    expect(stored.stack).toContain('boom');
  });

  // celilo#623 — the dispatcher builds `{ message, stack }` so it can append
  // handler output. String()-ing that stored "[object Object]" and buried the
  // readable text in a `value` nobody rendered.
  it('does not stringify an error-SHAPED object into [object Object]', () => {
    const stored = JSON.parse(serializeError({ message: 'handler exited with code 1' }));
    expect(stored.message).toBe('handler exited with code 1');
  });

  it('still falls back to String() for a non-error value', () => {
    expect(JSON.parse(serializeError(42)).message).toBe('42');
  });
});

describe('describeError', () => {
  it('unwraps the double-wrapped rows written before the fix', () => {
    const legacy = JSON.stringify({
      message: '[object Object]',
      value: { message: 'handler timed out after 30000ms' },
    });
    expect(describeError(legacy)).toBe('handler timed out after 30000ms');
  });

  it('reads a normally-serialized error', () => {
    expect(describeError(serializeError(new Error('boom')))).toBe('boom');
  });

  it('passes through null and unparseable text unchanged', () => {
    expect(describeError(null)).toBeNull();
    expect(describeError('sweep-reset (likely dispatcher crash)')).toBe(
      'sweep-reset (likely dispatcher crash)',
    );
  });
});
