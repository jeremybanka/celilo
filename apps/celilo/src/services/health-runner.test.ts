import { describe, expect, test } from 'bun:test';
import { nextModuleState } from './health-runner';

/**
 * The D15 rule: a scheduled (monitor-driven) health check observes only and
 * never moves module lifecycle state; an operator-invoked one still does.
 *
 * These are the cases that regress invisibly — a wrong boolean here does not
 * throw, it just makes `celilo module list` flicker between INSTALLED and
 * VERIFIED every monitor interval.
 */
describe('nextModuleState', () => {
  describe('operator-invoked run (unattended = false)', () => {
    test('passing check verifies an INSTALLED module', () => {
      expect(nextModuleState('INSTALLED', 'healthy', false)).toBe('VERIFIED');
    });

    test('a warning still verifies — degraded is not failure', () => {
      expect(nextModuleState('INSTALLED', 'degraded', false)).toBe('VERIFIED');
    });

    test('failing check un-verifies a VERIFIED module', () => {
      expect(nextModuleState('VERIFIED', 'unhealthy', false)).toBe('INSTALLED');
    });

    test('failing check on an already-INSTALLED module changes nothing', () => {
      expect(nextModuleState('INSTALLED', 'unhealthy', false)).toBeNull();
    });
  });

  describe('scheduled run (unattended = true)', () => {
    test('failing check does NOT un-verify a VERIFIED module', () => {
      expect(nextModuleState('VERIFIED', 'unhealthy', true)).toBeNull();
    });

    test('passing check does NOT verify an INSTALLED module', () => {
      expect(nextModuleState('INSTALLED', 'healthy', true)).toBeNull();
    });

    test('no status moves state, whatever the module is currently in', () => {
      const states = ['INSTALLED', 'VERIFIED', 'ERROR', 'CONFIGURED'] as const;
      const statuses = ['healthy', 'degraded', 'unhealthy'] as const;
      for (const state of states) {
        for (const status of statuses) {
          expect(nextModuleState(state, status, true)).toBeNull();
        }
      }
    });
  });
});
