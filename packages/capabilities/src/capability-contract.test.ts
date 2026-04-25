import { describe, expect, test } from 'bun:test';
import {
  CAPABILITY_CONTRACT_VERSIONS,
  compareConsumerToProvider,
  compareProviderToRuntime,
  parseContractVersion,
} from './capability-contract';
import { KNOWN_CAPABILITY_NAMES } from './capability-registry';

describe('CAPABILITY_CONTRACT_VERSIONS coverage', () => {
  test('every known capability has a contract version', () => {
    const missing = KNOWN_CAPABILITY_NAMES.filter(
      (name) => !(name in CAPABILITY_CONTRACT_VERSIONS),
    );
    expect(missing).toEqual([]);
  });

  test('no extra entries beyond the known capabilities', () => {
    const extras = Object.keys(CAPABILITY_CONTRACT_VERSIONS).filter(
      (name) => !KNOWN_CAPABILITY_NAMES.includes(name as (typeof KNOWN_CAPABILITY_NAMES)[number]),
    );
    expect(extras).toEqual([]);
  });

  test('every version parses as a valid semver triple', () => {
    for (const [name, version] of Object.entries(CAPABILITY_CONTRACT_VERSIONS)) {
      const parts = parseContractVersion(version);
      expect(parts.length).toBe(3);
      // No NaN or negatives — `parseContractVersion` defaults to 0 on garbage,
      // so explicit assertion that the entry isn't accidentally empty.
      expect(parts.every((n) => Number.isInteger(n) && n >= 0)).toBe(true);
      expect(`${name}@${parts.join('.')}`).toBe(`${name}@${version}`);
    }
  });
});

describe('parseContractVersion', () => {
  test.each([
    ['1.0.0', [1, 0, 0]],
    ['v2.3.4', [2, 3, 4]],
    ['1.0.0-beta.1', [1, 0, 0]],
    ['1.2.3+sha.abc', [1, 2, 3]],
    ['', [0, 0, 0]],
    ['garbage', [0, 0, 0]],
  ])('parseContractVersion(%j) = %j', (input, expected) => {
    expect(parseContractVersion(input)).toEqual(expected as [number, number, number]);
  });
});

describe('compareProviderToRuntime', () => {
  test('exact match is compatible', () => {
    expect(compareProviderToRuntime('1.0.0', '1.0.0')).toEqual({ compatible: true });
  });

  test('provider built against older framework minor is compatible (backward compat)', () => {
    expect(compareProviderToRuntime('1.0.0', '1.2.0')).toEqual({ compatible: true });
  });

  test('provider claims newer minor than runtime → framework rebuilt with fewer methods?', () => {
    const r = compareProviderToRuntime('1.5.0', '1.2.0');
    expect(r.compatible).toBe(false);
    if (!r.compatible) expect(r.reason).toBe('minor_mismatch_higher');
  });

  test('provider major higher than runtime → framework needs upgrading', () => {
    const r = compareProviderToRuntime('2.0.0', '1.0.0');
    expect(r.compatible).toBe(false);
    if (!r.compatible) expect(r.reason).toBe('major_mismatch_higher');
  });

  test('provider major lower than runtime → provider needs rebuilding', () => {
    const r = compareProviderToRuntime('1.0.0', '2.0.0');
    expect(r.compatible).toBe(false);
    if (!r.compatible) expect(r.reason).toBe('major_mismatch_lower');
  });
});

describe('compareConsumerToProvider', () => {
  test('exact match is compatible', () => {
    expect(compareConsumerToProvider('1.0.0', '1.0.0')).toEqual({ compatible: true });
  });

  test('consumer requires older minor than provider has → provider supports it (compatible)', () => {
    expect(compareConsumerToProvider('1.1.0', '1.5.0')).toEqual({ compatible: true });
  });

  test('consumer requires newer minor than provider has → provider too old', () => {
    const r = compareConsumerToProvider('1.5.0', '1.2.0');
    expect(r.compatible).toBe(false);
    if (!r.compatible) expect(r.reason).toBe('caller_minor_too_old');
  });

  test('consumer requires newer major than provider has', () => {
    const r = compareConsumerToProvider('2.0.0', '1.0.0');
    expect(r.compatible).toBe(false);
    if (!r.compatible) expect(r.reason).toBe('major_mismatch_higher');
  });

  test('consumer requires older major than provider has', () => {
    const r = compareConsumerToProvider('1.0.0', '2.0.0');
    expect(r.compatible).toBe(false);
    if (!r.compatible) expect(r.reason).toBe('major_mismatch_lower');
  });
});
