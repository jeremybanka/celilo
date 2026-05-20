/**
 * Unit tests for `celilo system apply-config`.
 *
 * The parser is pure (key=value handling); we test it directly. The
 * actual DB write goes through `initializeSystem` which is already
 * covered by system-init's tests — we just confirm apply-config's
 * thin wrapper hands the right shape to it.
 */

import { describe, expect, test } from 'bun:test';
import { parseKeyValueArgs } from './system-apply-config';

describe('parseKeyValueArgs', () => {
  test('empty args → empty overrides + no errors', () => {
    expect(parseKeyValueArgs([])).toEqual({ overrides: {}, errors: [] });
  });

  test('parses a single key=value', () => {
    expect(parseKeyValueArgs(['network.dmz.subnet=10.0.10.0/24'])).toEqual({
      overrides: { 'network.dmz.subnet': '10.0.10.0/24' },
      errors: [],
    });
  });

  test('parses multiple key=value pairs', () => {
    const result = parseKeyValueArgs([
      'network.dmz.subnet=10.0.10.0/24',
      'dns.primary=1.1.1.1',
      'dns.fallback=8.8.8.8 1.1.1.1',
    ]);
    expect(result.overrides).toEqual({
      'network.dmz.subnet': '10.0.10.0/24',
      'dns.primary': '1.1.1.1',
      'dns.fallback': '8.8.8.8 1.1.1.1',
    });
    expect(result.errors).toEqual([]);
  });

  test('records error for positional without "="', () => {
    const result = parseKeyValueArgs(['not-a-pair']);
    expect(result.overrides).toEqual({});
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('Expected key=value');
  });

  test('only-equal at index 0 is rejected (empty key)', () => {
    // `=value` has eqIndex 0, which the parser rejects so we don't
    // accept anonymous keys.
    const result = parseKeyValueArgs(['=orphan']);
    expect(result.errors).toHaveLength(1);
  });

  test('preserves values containing "=" (splits on first "=" only)', () => {
    // SSH public keys end with `user@host`, but trailing `=` characters
    // appear in base64-encoded key bodies. Make sure those survive.
    const sshKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA== user@host';
    const result = parseKeyValueArgs([`ssh.public_key=${sshKey}`]);
    expect(result.overrides['ssh.public_key']).toBe(sshKey);
  });

  test('keys can contain dots (system config convention)', () => {
    const result = parseKeyValueArgs(['network.dmz.subnet=10.0.10.0/24']);
    expect(result.overrides['network.dmz.subnet']).toBe('10.0.10.0/24');
  });

  test('later occurrences of a key overwrite earlier ones', () => {
    const result = parseKeyValueArgs(['dns.primary=1.1.1.1', 'dns.primary=8.8.8.8']);
    expect(result.overrides['dns.primary']).toBe('8.8.8.8');
  });
});
