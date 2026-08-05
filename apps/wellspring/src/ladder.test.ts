/**
 * §5.6 — suppression, attribution, key stability, grace window, and the store's
 * three verbs.
 */

import { describe, expect, test } from 'bun:test';
import { type Finding, type Rung, finding, findingKey } from './findings';
import {
  GRACE_WINDOW_MS,
  LADDER,
  ancestorsOf,
  applySuppression,
  isActionable,
  isAncestor,
  rootCause,
} from './ladder';
import {
  acknowledge,
  isAcknowledged,
  isSilenced,
  markFullRun,
  observe,
  resolve,
  silence,
} from './store';

const f = (rung: Rung, severity: Finding['severity'], target = 'x'): Finding =>
  finding({ rung, key: findingKey(rung, target, 'c'), severity, title: `${rung} ${severity}` });

describe('the ladder', () => {
  test('posture is NOT in the causal chain', () => {
    // The local firewall explains a filtered port; it is not a step traffic
    // passes through. As an ancestor, "the firewall is on" — the normal state —
    // would suppress the entire ladder.
    expect(LADDER).not.toContain('posture');
  });

  test('ancestors are the rungs below, nearest first', () => {
    expect(ancestorsOf('resolution')[0]).toBe('resolver');
    expect(ancestorsOf('link')).toEqual([]);
    expect(isAncestor('gateway', 'transit')).toBe(true);
    expect(isAncestor('transit', 'gateway')).toBe(false);
  });
});

describe('suppression', () => {
  test('a failing lower rung suppresses faults above it, and they name it', () => {
    const gateway = f('gateway', 'fault');
    const out = applySuppression([gateway, f('resolution', 'fault'), f('app', 'fault')]);
    expect(out.find((x) => x.rung === 'gateway')?.suppressedBy).toBeNull();
    expect(out.find((x) => x.rung === 'resolution')?.suppressedBy).toBe(gateway.key);
    expect(out.find((x) => x.rung === 'app')?.suppressedBy).toBe(gateway.key);
  });

  test('suppressed findings are still LISTED — the blast radius stays visible', () => {
    const out = applySuppression([f('gateway', 'fault'), f('app', 'fault')]);
    expect(out).toHaveLength(2);
  });

  test('ancestors of the failure are never suppressed', () => {
    const out = applySuppression([f('link', 'fault'), f('gateway', 'fault')]);
    // link is the root; gateway is above it and suppressed. Neither direction
    // lets a higher rung suppress a lower one.
    expect(out.find((x) => x.rung === 'link')?.suppressedBy).toBeNull();
    expect(out.find((x) => x.rung === 'gateway')?.suppressedBy).toBe(out[0]?.key);
  });

  test('the suppressor is the LOWEST failing rung, not the nearest', () => {
    // Naming the nearest one sends the operator to a symptom.
    const link = f('link', 'fault');
    const out = applySuppression([link, f('gateway', 'fault'), f('app', 'fault')]);
    expect(out.find((x) => x.rung === 'app')?.suppressedBy).toBe(link.key);
  });

  test('a healthy finding above a failure is NOT suppressed', () => {
    // "transit works while the gateway is down" is surprising and worth
    // seeing, not noise to hide.
    const out = applySuppression([f('gateway', 'fault'), f('transit', 'info')]);
    expect(out.find((x) => x.rung === 'transit')?.suppressedBy).toBeNull();
  });

  test('off-chain rungs are never suppressed', () => {
    const out = applySuppression([f('link', 'fault'), f('posture', 'info')]);
    expect(out.find((x) => x.rung === 'posture')?.suppressedBy).toBeNull();
  });

  test('with nothing failing, nothing is suppressed', () => {
    const out = applySuppression([f('link', 'info'), f('app', 'info')]);
    expect(out.every((x) => x.suppressedBy === null)).toBe(true);
    expect(rootCause(out)).toBeNull();
  });

  test('rootCause is the one thing to fix', () => {
    const link = f('link', 'fault');
    expect(rootCause([f('app', 'fault'), link, f('resolver', 'fault')])?.key).toBe(link.key);
  });
});

describe('finding keys', () => {
  test('the grammar is <source>:<target>[/check:<name>]', () => {
    expect(findingKey('resolver', 'Wi-Fi', 'dhcp-divergence')).toBe(
      'resolver:Wi-Fi/check:dhcp-divergence',
    );
    expect(findingKey('link', 'en0')).toBe('link:en0');
  });

  test('the same defect keys identically on two runs', () => {
    expect(f('gateway', 'fault').key).toBe(f('gateway', 'fault').key);
  });
});

describe('the grace window', () => {
  const fault = { ...f('gateway', 'fault'), suppressedBy: null };

  test('a brand-new fault is NOT actionable — the machine may be mid-roam', () => {
    expect(isActionable(fault, 1_000, 1_000 + GRACE_WINDOW_MS - 1)).toBe(false);
  });

  test('a fault observed for the whole window IS actionable', () => {
    expect(isActionable(fault, 1_000, 1_000 + GRACE_WINDOW_MS)).toBe(true);
  });

  test('a fault with no history is not actionable — it has been seen for 0s', () => {
    expect(isActionable(fault, undefined, 999_999)).toBe(false);
  });

  test('a suppressed fault is never actionable, however long it has been there', () => {
    const suppressed = { ...fault, suppressedBy: 'link:en0/check:carrier' };
    expect(isActionable(suppressed, 0, 999_999)).toBe(false);
  });

  test('a non-fault is never actionable', () => {
    expect(isActionable({ ...f('link', 'info'), suppressedBy: null }, 0, 999_999)).toBe(false);
  });
});

describe('the store', () => {
  test('observe records first and last sighting', () => {
    const s = observe({ version: 1, findings: {} }, ['k'], 100);
    expect(s.findings.k).toEqual({ firstSeen: 100, lastSeen: 100 });
  });

  test('a flapping fault does NOT reset firstSeen — otherwise grace never elapses', () => {
    let s = observe({ version: 1, findings: {} }, ['k'], 100);
    s = observe(s, ['k'], 200);
    expect(s.findings.k?.firstSeen).toBe(100);
    expect(s.findings.k?.lastSeen).toBe(200);
  });

  test('a resolved finding that recurs comes back as NEW', () => {
    let s = observe({ version: 1, findings: {} }, ['k'], 100);
    s = resolve(s, 'k', 150);
    s = observe(s, ['k'], 500);
    expect(s.findings.k?.firstSeen).toBe(500);
    expect(s.findings.k?.resolvedAt).toBeUndefined();
  });

  test('ack, silence and resolve stay distinct', () => {
    let s = observe({ version: 1, findings: {} }, ['a', 'b', 'c'], 0);
    s = acknowledge(s, 'a', 10);
    s = silence(s, 'b', 1_000, 10);
    s = resolve(s, 'c', 10);

    // ack: seen, still a fault, not silenced.
    expect(isAcknowledged(s, 'a')).toBe(true);
    expect(isSilenced(s, 'a', 20)).toBe(false);
    // silence: not acknowledged, and it expires.
    expect(isAcknowledged(s, 'b')).toBe(false);
    expect(isSilenced(s, 'b', 20)).toBe(true);
    expect(isSilenced(s, 'b', 2_000)).toBe(false);
    // resolve: neither of the other two.
    expect(isAcknowledged(s, 'c')).toBe(false);
    expect(isSilenced(s, 'c', 20)).toBe(false);
    expect(s.findings.c?.resolvedAt).toBe(10);
  });

  test('a silence is bounded — it cannot hide a fault forever', () => {
    const s = silence({ version: 1, findings: {} }, 'k', 1_000, 0);
    expect(s.findings.k?.silencedUntil).toBe(1_000);
    expect(isSilenced(s, 'k', 1_001)).toBe(false);
  });
});

describe('store mutators preserve fields they do not know about', () => {
  test('a quick tick must not erase when the full ladder last ran', () => {
    // Every mutator used to rebuild the store as `{version, findings}`, which
    // dropped `lastFullRunAt`. The symptom would have been an icon stuck on
    // `partial` forever, with no error anywhere.
    const withFull = markFullRun({ version: 1, findings: {} }, 5_000);
    expect(observe(withFull, ['k'], 6_000).lastFullRunAt).toBe(5_000);
    expect(acknowledge(withFull, 'k', 6_000).lastFullRunAt).toBe(5_000);
    expect(silence(withFull, 'k', 9_000, 6_000).lastFullRunAt).toBe(5_000);
    expect(resolve(withFull, 'k', 6_000).lastFullRunAt).toBe(5_000);
  });

  test('markFullRun keeps the findings it was given', () => {
    const observed = observe({ version: 1, findings: {} }, ['k'], 1_000);
    expect(markFullRun(observed, 2_000).findings.k?.firstSeen).toBe(1_000);
  });
});
