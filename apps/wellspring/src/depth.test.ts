/**
 * §2.5 — every row of the verdict table, including both the false-alarm and
 * the false-reassurance rows.
 */

import { describe, expect, test } from 'bun:test';
import { type DepthOutcome, type DepthResult, assess, isFault, skipped, verdictFor } from './depth';

const d = (depth: DepthResult['depth'], outcome: DepthOutcome, detail = ''): DepthResult => ({
  depth,
  outcome,
  detail,
});

describe('the verdict table', () => {
  test('all three depths agree: healthy', () => {
    expect(verdictFor('ok', 'ok', 'ok')).toBe('healthy');
  });

  test('FALSE REASSURANCE — reachable at L3 and L4, dead at L7', () => {
    // The founding observation: ICMP reply, TCP :53 accepted, empty answer.
    expect(verdictFor('ok', 'ok', 'fail')).toBe('service-misconfigured');
    expect(isFault('service-misconfigured')).toBe(true);
  });

  test('FALSE ALARM — ICMP filtered, everything else fine, NOT a fault', () => {
    expect(verdictFor('fail', 'ok', 'ok')).toBe('healthy-icmp-filtered');
    expect(isFault('healthy-icmp-filtered')).toBe(false);
  });

  test('host answers, port does not: filtered port, not a dead host', () => {
    expect(verdictFor('ok', 'fail', 'skipped')).toBe('port-filtered');
  });

  test('nothing answers at any depth: unreachable', () => {
    expect(verdictFor('fail', 'fail', 'skipped')).toBe('unreachable');
  });

  test('everything succeeds and the answer is wrong: intercepted', () => {
    expect(verdictFor('ok', 'ok', 'unexpected')).toBe('intercepted');
  });

  test('transport connected, nothing spoke the protocol: insufficient evidence', () => {
    expect(verdictFor('ok', 'ok', 'skipped')).toBe('transport-only');
    expect(isFault('transport-only')).toBe(false);
  });

  test('L7 success proves transport even when L4 was skipped', () => {
    expect(verdictFor('ok', 'skipped', 'ok')).toBe('healthy');
  });
});

describe('ICMP never decides on its own', () => {
  const outcomes: DepthOutcome[] = ['ok', 'fail', 'unexpected', 'skipped'];

  test('an ICMP failure alone never produces a fault', () => {
    for (const l4 of outcomes) {
      for (const l7 of outcomes) {
        const withIcmp = verdictFor('ok', l4, l7);
        const withoutIcmp = verdictFor('fail', l4, l7);
        // The only difference L3 is allowed to make is annotating an otherwise
        // healthy result, or separating a filtered port from an unreachable
        // host once L4 has ALREADY failed.
        const permitted =
          withIcmp === withoutIcmp ||
          (withIcmp === 'healthy' && withoutIcmp === 'healthy-icmp-filtered') ||
          (withIcmp === 'port-filtered' && withoutIcmp === 'unreachable');
        expect({ l4, l7, withIcmp, withoutIcmp, permitted }).toMatchObject({ permitted: true });
      }
    }
  });

  test('when L4 and L7 both succeed the verdict is never a fault, whatever L3 said', () => {
    for (const l3 of outcomes) {
      expect(isFault(verdictFor(l3, 'ok', 'ok'))).toBe(false);
    }
  });

  test('with only an ICMP result, the verdict is unknown — not unreachable', () => {
    expect(verdictFor('fail', 'skipped', 'skipped')).toBe('unknown');
    expect(isFault('unknown')).toBe(false);
    expect(verdictFor('ok', 'skipped', 'skipped')).toBe('unknown');
  });
});

describe('assess', () => {
  test('names the shallowest failing depth', () => {
    const probe = assess('a resolver', d('l3', 'ok'), d('l4', 'ok'), d('l7', 'fail'));
    expect(probe.firstFailingDepth).toBe('l7');
    expect(probe.verdict).toBe('service-misconfigured');
  });

  test('records ICMP filtering as an observation, not a failure', () => {
    const probe = assess('a resolver', d('l3', 'fail'), d('l4', 'ok'), d('l7', 'ok'));
    expect(probe.icmpFiltered).toBe(true);
    expect(isFault(probe.verdict)).toBe(false);
  });

  test('a wholly unprobed target is unknown, and unknown is not a fault', () => {
    const probe = assess('a resolver', skipped('l3'), skipped('l4'), skipped('l7'));
    expect(probe.verdict).toBe('unknown');
    expect(probe.firstFailingDepth).toBeNull();
    expect(probe.icmpFiltered).toBe(false);
  });
});
