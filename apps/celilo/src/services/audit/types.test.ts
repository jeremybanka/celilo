import { describe, expect, test } from 'bun:test';
import { type DriftFinding, computeVerdict } from './types';

const drift: DriftFinding = {
  category: 'module_versions',
  severity: 'drift',
  code: 'module_version_drift',
  message: 'caddy: 1.2.0 → 1.3.0 available',
  subject: 'caddy',
};

const blocked: DriftFinding = {
  category: 'capability_abi',
  severity: 'blocked',
  code: 'capability_abi_mismatch',
  message: 'lunacycle requires public_web@2 but caddy provides 1',
  subject: 'lunacycle',
};

describe('computeVerdict', () => {
  test('READY when no findings', () => {
    expect(computeVerdict([])).toBe('READY');
  });

  test('DRIFT when only drift-severity findings', () => {
    expect(computeVerdict([drift, { ...drift, subject: 'iptables' }])).toBe('DRIFT');
  });

  test('BLOCKED when any finding is blocked', () => {
    expect(computeVerdict([drift, blocked])).toBe('BLOCKED');
  });

  test('BLOCKED takes precedence regardless of order', () => {
    expect(computeVerdict([blocked, drift])).toBe('BLOCKED');
  });
});
