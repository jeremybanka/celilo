import { describe, expect, test } from 'bun:test';
import { PublishAuth, hashToken } from './auth';

describe('PublishAuth', () => {
  test('no tokens configured → fail-closed (nothing authorizes)', () => {
    const auth = new PublishAuth('');
    expect(auth.hasTokens()).toBe(false);
    expect(auth.authorize('Bearer anything')).toBe(false);
    expect(auth.authorize(null)).toBe(false);
  });

  test('a configured token authorizes, with or without the Bearer prefix', () => {
    const auth = new PublishAuth('s3cret-token');
    expect(auth.hasTokens()).toBe(true);
    expect(auth.authorize('Bearer s3cret-token')).toBe(true);
    expect(auth.authorize('s3cret-token')).toBe(true);
    expect(auth.authorize('bearer s3cret-token')).toBe(true); // case-insensitive prefix
  });

  test('a wrong or absent token is rejected', () => {
    const auth = new PublishAuth('s3cret-token');
    expect(auth.authorize('Bearer wrong')).toBe(false);
    expect(auth.authorize('')).toBe(false);
    expect(auth.authorize(null)).toBe(false);
  });

  test('multiple newline-separated tokens each authorize; blank lines ignored', () => {
    const auth = new PublishAuth('token-a\n\ntoken-b\n');
    expect(auth.authorize('Bearer token-a')).toBe(true);
    expect(auth.authorize('Bearer token-b')).toBe(true);
    expect(auth.authorize('Bearer token-c')).toBe(false);
  });

  test('hashToken is stable and trims whitespace', () => {
    expect(hashToken('abc')).toBe(hashToken(' abc '));
    expect(hashToken('abc')).not.toBe(hashToken('abd'));
    expect(hashToken('abc')).toMatch(/^[0-9a-f]{64}$/);
  });
});
