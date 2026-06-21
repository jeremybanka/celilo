import { describe, expect, test } from 'bun:test';
import { pickUpgradePolicy } from './module-upgrade';

describe('pickUpgradePolicy (ISS-0138 — config override > manifest default > by-semver)', () => {
  test('operator config wins over the manifest default', () => {
    expect(pickUpgradePolicy('always-safe', 'always-fast')).toBe('always-safe');
  });

  test('manifest default applies when there is no config override', () => {
    expect(pickUpgradePolicy(undefined, 'always-fast')).toBe('always-fast');
  });

  test('defaults to by-semver when neither is set', () => {
    expect(pickUpgradePolicy(undefined, undefined)).toBe('by-semver');
  });

  test('an unknown value falls back to by-semver (no crash on bad input)', () => {
    expect(pickUpgradePolicy('bogus', undefined)).toBe('by-semver');
    expect(pickUpgradePolicy(undefined, 'nonsense')).toBe('by-semver');
  });
});
