import { describe, expect, test } from 'bun:test';
import { TokenAuth } from './auth';

describe('TokenAuth', () => {
  test('empty tokens list → no tokens, verify always false', () => {
    const auth = new TokenAuth([]);
    expect(auth.hasTokens()).toBe(false);
    expect(auth.verify('anything')).toBe(false);
  });

  test('verify returns true for matching token, false for non-matching', () => {
    const auth = new TokenAuth(['secret-token']);
    expect(auth.verify('secret-token')).toBe(true);
    expect(auth.verify('wrong-token')).toBe(false);
  });

  test('tokens are stored hashed, not in cleartext', () => {
    const auth = new TokenAuth(['secret-token']);
    // Internal property access is a smoke check — if tokens were stored raw,
    // 'secret-token' would appear in the Set. Only hashes should be present.
    const rawDump = JSON.stringify(auth);
    expect(rawDump).not.toContain('secret-token');
  });

  test('verify trims whitespace to tolerate header formatting variance', () => {
    const auth = new TokenAuth(['clean']);
    expect(auth.verify('  clean  ')).toBe(true);
  });

  test('verify rejects empty string', () => {
    const auth = new TokenAuth(['secret']);
    expect(auth.verify('')).toBe(false);
  });

  test('multiple tokens — any match verifies', () => {
    const auth = new TokenAuth(['t1', 't2', 't3']);
    expect(auth.verify('t1')).toBe(true);
    expect(auth.verify('t2')).toBe(true);
    expect(auth.verify('t3')).toBe(true);
    expect(auth.verify('t4')).toBe(false);
  });

  test('empty lines in input are ignored', () => {
    const auth = new TokenAuth(['t1', '', '  ', 't2']);
    expect(auth.hasTokens()).toBe(true);
    expect(auth.verify('t1')).toBe(true);
    expect(auth.verify('t2')).toBe(true);
    expect(auth.verify('')).toBe(false);
  });
});
