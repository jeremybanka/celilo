/**
 * Build-bus signing + replay-protection tests. Pure functions — no
 * network, no time mocking required (isFresh takes `now` as an
 * arg).
 */

import { describe, expect, test } from 'bun:test';
import {
  canonicalJsonStringify,
  isFresh,
  signEvent,
  verifyEvent,
} from '../src/build-bus/signing';
import type { PublishEvent } from '../src/build-bus/types';

function buildEvent(overrides: Partial<PublishEvent> = {}): PublishEvent {
  return {
    eventId: '00000000-0000-4000-8000-000000000000',
    timestamp: '2026-05-17T12:00:00.000Z',
    registry: 'npm',
    tag: 'latest',
    package: { name: '@celilo/cli', version: '0.4.0' },
    ...overrides,
  };
}

describe('canonicalJsonStringify', () => {
  test('sorts object keys', () => {
    expect(canonicalJsonStringify({ b: 1, a: 2, c: 3 })).toBe('{"a":2,"b":1,"c":3}');
  });

  test('sorts nested object keys', () => {
    expect(canonicalJsonStringify({ z: { b: 1, a: 2 }, a: 1 })).toBe(
      '{"a":1,"z":{"a":2,"b":1}}',
    );
  });

  test('preserves array order (indices have meaning)', () => {
    expect(canonicalJsonStringify({ items: [3, 1, 2] })).toBe('{"items":[3,1,2]}');
  });

  test('produces same output regardless of input key order (idempotent for signing)', () => {
    const a = canonicalJsonStringify({ a: 1, b: { c: 2, d: 3 } });
    const b = canonicalJsonStringify({ b: { d: 3, c: 2 }, a: 1 });
    expect(a).toBe(b);
  });

  test('handles primitives at the top level', () => {
    expect(canonicalJsonStringify(42)).toBe('42');
    expect(canonicalJsonStringify('hello')).toBe('"hello"');
    expect(canonicalJsonStringify(null)).toBe('null');
  });
});

describe('signEvent / verifyEvent', () => {
  test('signature has sha256= prefix and 64-char hex digest', () => {
    const sig = signEvent(buildEvent(), 'shared-secret');
    expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
  });

  test('same event + same secret produces same signature', () => {
    const event = buildEvent();
    expect(signEvent(event, 'secret')).toBe(signEvent(event, 'secret'));
  });

  test('different secrets produce different signatures', () => {
    const event = buildEvent();
    expect(signEvent(event, 'secret-a')).not.toBe(signEvent(event, 'secret-b'));
  });

  test('different events produce different signatures', () => {
    const a = signEvent(buildEvent({ package: { name: '@a/x', version: '1.0.0' } }), 'k');
    const b = signEvent(buildEvent({ package: { name: '@b/x', version: '1.0.0' } }), 'k');
    expect(a).not.toBe(b);
  });

  test('verify returns true for a valid signature', () => {
    const event = buildEvent();
    const sig = signEvent(event, 'k');
    expect(verifyEvent(event, sig, 'k')).toBe(true);
  });

  test('verify returns false for the wrong secret', () => {
    const event = buildEvent();
    const sig = signEvent(event, 'real-secret');
    expect(verifyEvent(event, sig, 'wrong-secret')).toBe(false);
  });

  test('verify returns false for a tampered event', () => {
    const event = buildEvent();
    const sig = signEvent(event, 'k');
    const tampered = buildEvent({ package: { name: '@evil/pkg', version: '0.4.0' } });
    expect(verifyEvent(tampered, sig, 'k')).toBe(false);
  });

  test('verify returns false for a missing sha256= prefix', () => {
    const event = buildEvent();
    const sig = signEvent(event, 'k').replace(/^sha256=/, '');
    expect(verifyEvent(event, sig, 'k')).toBe(false);
  });

  test('verify returns false for a length-mismatched signature (no throw)', () => {
    // Defensive: timingSafeEqual throws on length mismatch. We want a
    // clean false instead.
    expect(verifyEvent(buildEvent(), 'sha256=tooshort', 'k')).toBe(false);
    expect(verifyEvent(buildEvent(), `sha256=${'a'.repeat(100)}`, 'k')).toBe(false);
  });

  test('signature is stable across key-order permutations in nested fields', () => {
    // The canonical encoder sorts keys, so two semantically-equal
    // events with different in-memory key orders should sign to the
    // same digest. Critical: subscribers can re-parse JSON and the
    // signature still verifies.
    const a: PublishEvent = {
      eventId: '00000000-0000-4000-8000-000000000000',
      timestamp: '2026-05-17T12:00:00.000Z',
      registry: 'npm',
      tag: 'latest',
      package: { name: '@celilo/cli', version: '0.4.0' },
    };
    const b: PublishEvent = {
      package: { version: '0.4.0', name: '@celilo/cli' },
      tag: 'latest',
      registry: 'npm',
      timestamp: '2026-05-17T12:00:00.000Z',
      eventId: '00000000-0000-4000-8000-000000000000',
    };
    expect(signEvent(a, 'k')).toBe(signEvent(b, 'k'));
  });
});

describe('isFresh', () => {
  const now = Date.parse('2026-05-17T12:00:00.000Z');

  test('accepts an event at exactly "now"', () => {
    expect(isFresh(buildEvent({ timestamp: '2026-05-17T12:00:00.000Z' }), { now })).toBe(true);
  });

  test('accepts an event a few minutes in the past', () => {
    expect(isFresh(buildEvent({ timestamp: '2026-05-17T11:55:00.000Z' }), { now })).toBe(true);
  });

  test('rejects an event 7 hours in the past (default max-age 6h)', () => {
    expect(isFresh(buildEvent({ timestamp: '2026-05-17T05:00:00.000Z' }), { now })).toBe(false);
  });

  test('rejects an event 7 hours in the future (clock-skew bound)', () => {
    expect(isFresh(buildEvent({ timestamp: '2026-05-17T19:00:00.000Z' }), { now })).toBe(false);
  });

  test('rejects an event with an unparseable timestamp', () => {
    expect(isFresh(buildEvent({ timestamp: 'not a date' }), { now })).toBe(false);
  });

  test('respects a custom maxAgeMs', () => {
    // 30-minute window: 31 minutes ago is too old.
    const oldEvent = buildEvent({ timestamp: '2026-05-17T11:29:00.000Z' });
    expect(isFresh(oldEvent, { now, maxAgeMs: 30 * 60 * 1000 })).toBe(false);
    expect(isFresh(oldEvent, { now, maxAgeMs: 60 * 60 * 1000 })).toBe(true);
  });
});
