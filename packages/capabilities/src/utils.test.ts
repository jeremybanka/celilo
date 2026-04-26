import { describe, expect, test } from 'bun:test';
import { shellEscape, shellEscapeArray, subdomainOf } from './utils';

describe('shellEscape', () => {
  test('wraps simple paths in single quotes', () => {
    expect(shellEscape('/tmp/foo')).toBe("'/tmp/foo'");
  });

  test('escapes embedded single quotes', () => {
    expect(shellEscape("/tmp/Bob's files")).toBe("'/tmp/Bob'\\''s files'");
  });

  test('throws on empty input', () => {
    expect(() => shellEscape('')).toThrow();
  });
});

describe('shellEscapeArray', () => {
  test('escapes each element', () => {
    expect(shellEscapeArray(['/a', '/b c'])).toEqual(["'/a'", "'/b c'"]);
  });
});

describe('subdomainOf', () => {
  test('strips the leading label of a 3-part FQDN', () => {
    const cap = { defaultHostname: 'www.iamtheinternet.org' };
    expect(subdomainOf(cap, 'auth')).toBe('auth.iamtheinternet.org');
  });

  test('strips the leading label of a 4-part FQDN (e.g. .co.uk)', () => {
    const cap = { defaultHostname: 'www.example.co.uk' };
    expect(subdomainOf(cap, 'auth')).toBe('auth.example.co.uk');
  });

  test('prepends to the apex when defaultHostname is 2 parts', () => {
    const cap = { defaultHostname: 'celilo.computer' };
    expect(subdomainOf(cap, 'auth')).toBe('auth.celilo.computer');
  });

  test('rejects multi-label labels', () => {
    const cap = { defaultHostname: 'www.example.com' };
    expect(() => subdomainOf(cap, 'a.b')).toThrow();
  });

  test('rejects empty label', () => {
    const cap = { defaultHostname: 'www.example.com' };
    expect(() => subdomainOf(cap, '')).toThrow();
  });

  test('rejects empty defaultHostname', () => {
    expect(() => subdomainOf({ defaultHostname: '' }, 'auth')).toThrow();
  });
});
