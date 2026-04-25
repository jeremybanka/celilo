import { describe, expect, test } from 'bun:test';
import { isValidName, isValidVersion, validateNameAndVersion } from './validation';

describe('isValidName', () => {
  test.each(['homebridge', 'my-module', 'a', 'a1', 'dns-external', 'x-y-z-2'])(
    'accepts %s',
    (name) => {
      expect(isValidName(name)).toBe(true);
    },
  );

  test.each([
    ['empty', ''],
    ['uppercase', 'Homebridge'],
    ['underscore', 'my_module'],
    ['leading hyphen', '-foo'],
    ['trailing hyphen', 'foo-'],
    ['double hyphen', 'foo--bar'],
    ['space', 'foo bar'],
    ['path traversal', '../etc'],
    ['slash', 'foo/bar'],
    ['dot', 'foo.bar'],
    ['null byte', 'foo\0bar'],
    ['newline', 'foo\nbar'],
    ['carriage return', 'foo\rbar'],
    ['URL-encoded slash after decode would be', '..%2F..'],
    ['over 128 chars', `${'a'.repeat(129)}`],
  ])('rejects %s', (_label, name) => {
    expect(isValidName(name)).toBe(false);
  });
});

describe('isValidVersion', () => {
  test.each(['1.0.0+1', '1.4.2+1', '0.0.1+99', '1.5.0+1', '2:1.0.0+1', '0.0.0+1'])(
    'accepts %s',
    (vers) => {
      expect(isValidVersion(vers)).toBe(true);
    },
  );

  test.each([
    ['empty', ''],
    ['no pkgrev', '1.0.0'],
    ['pkgrev not numeric', '1.0.0+abc'],
    ['semver not numeric', 'a.b.c+1'],
    ['hyphen pkgrev', '1.0.0-1'],
    ['path traversal', '../../etc'],
    ['slash', '1.0.0+1/foo'],
    ['dot-dot', '1.0.0+1/..'],
    ['null byte', '1.0.0+1\0'],
    ['newline', '1.0.0+1\n'],
    ['space', '1.0.0 +1'],
    ['extra dot', '1.0.0.0+1'],
    ['negative pkgrev', '1.0.0+-1'],
    ['four parts', '1.2.3.4+1'],
    ['pkgrev missing', '1.0.0+'],
    ['URL-encoded bad version', '..%2F..%2Fetc'],
    ['over 128 chars', `${'1'.repeat(129)}.0.0+1`],
  ])('rejects %s', (_label, vers) => {
    expect(isValidVersion(vers)).toBe(false);
  });
});

describe('validateNameAndVersion', () => {
  test('accepts a matched valid pair', () => {
    expect(validateNameAndVersion('homebridge', '1.4.2+1')).toEqual({ ok: true });
  });

  test('flags the name field when bad', () => {
    const r = validateNameAndVersion('../etc', '1.0.0+1');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.field).toBe('name');
  });

  test('flags the vers field when bad', () => {
    const r = validateNameAndVersion('homebridge', '../etc');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.field).toBe('vers');
  });

  test('reports name first when both are bad (fail-fast)', () => {
    const r = validateNameAndVersion('../etc', '1.0.0');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.field).toBe('name');
  });
});
