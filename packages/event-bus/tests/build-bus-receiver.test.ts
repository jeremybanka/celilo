/**
 * Build-bus receiver verification tests. Pure: takes an envelope +
 * secret + now, returns a discriminated outcome.
 */

import { describe, expect, test } from 'bun:test';
import { verifyEnvelope } from '../src/build-bus/receiver';
import { signEvent } from '../src/build-bus/signing';
import type { PublishEvent, WebhookEnvelope } from '../src/build-bus/types';

const NOW = Date.parse('2026-05-17T12:00:00.000Z');

function buildEvent(overrides: Partial<PublishEvent> = {}): PublishEvent {
  return {
    eventId: '22222222-2222-4222-8222-222222222222',
    timestamp: '2026-05-17T11:55:00.000Z',
    registry: 'npm',
    tag: 'latest',
    package: { name: '@celilo/cli', version: '0.4.0' },
    ...overrides,
  };
}

function envelope(event: PublishEvent, secret: string): WebhookEnvelope {
  return { event, signature: signEvent(event, secret) };
}

describe('verifyEnvelope', () => {
  test('accepts a fresh, properly-signed envelope', () => {
    const outcome = verifyEnvelope(envelope(buildEvent(), 'k'), { secret: 'k', now: NOW });
    expect(outcome).toEqual({ ok: true, eventId: '22222222-2222-4222-8222-222222222222' });
  });

  test('rejects when the signature was made with a different secret', () => {
    const outcome = verifyEnvelope(envelope(buildEvent(), 'attacker-secret'), {
      secret: 'real-secret',
      now: NOW,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('signature-invalid');
  });

  test('rejects a tampered event (signature was made before tamper)', () => {
    const event = buildEvent();
    const sig = signEvent(event, 'k');
    const tampered: WebhookEnvelope = {
      event: { ...event, package: { name: '@evil/x', version: '0.4.0' } },
      signature: sig,
    };
    const outcome = verifyEnvelope(tampered, { secret: 'k', now: NOW });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('signature-invalid');
  });

  test('rejects a stale event (older than maxAge window)', () => {
    const stale = envelope(buildEvent({ timestamp: '2026-05-17T04:00:00.000Z' }), 'k');
    const outcome = verifyEnvelope(stale, { secret: 'k', now: NOW });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('stale');
  });

  test('respects a custom maxAgeMs (tight window rejects an event that the default would accept)', () => {
    const tenMinutesAgo = envelope(buildEvent({ timestamp: '2026-05-17T11:50:00.000Z' }), 'k');
    expect(
      verifyEnvelope(tenMinutesAgo, { secret: 'k', now: NOW, maxAgeMs: 5 * 60 * 1000 }).ok,
    ).toBe(false);
    expect(verifyEnvelope(tenMinutesAgo, { secret: 'k', now: NOW }).ok).toBe(true);
  });

  test('flags a malformed envelope (no event field)', () => {
    // biome-ignore lint/suspicious/noExplicitAny: testing malformed input
    const outcome = verifyEnvelope({ signature: 'sha256=abc' } as any, { secret: 'k', now: NOW });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('malformed');
  });

  test('flags a malformed envelope (no signature)', () => {
    // biome-ignore lint/suspicious/noExplicitAny: testing malformed input
    const outcome = verifyEnvelope({ event: buildEvent() } as any, { secret: 'k', now: NOW });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('malformed');
  });

  test('flags a malformed envelope (event missing eventId)', () => {
    const event = buildEvent();
    // biome-ignore lint/suspicious/noExplicitAny: testing malformed input
    const broken = { ...event, eventId: undefined } as any;
    const outcome = verifyEnvelope(
      { event: broken, signature: 'sha256=anything' },
      {
        secret: 'k',
        now: NOW,
      },
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('malformed');
  });

  test('signature check fires before staleness check (avoids using untrusted timestamp)', () => {
    // An attacker sending a freshly-dated event with a wrong signature
    // should be rejected as signature-invalid, NOT as fresh-but-bad.
    // (Operational: the metric on signature failures matters more than
    // staleness; signature failure suggests credential misconfig.)
    const forged: WebhookEnvelope = {
      event: buildEvent(),
      signature: 'sha256=0000000000000000000000000000000000000000000000000000000000000000',
    };
    const outcome = verifyEnvelope(forged, { secret: 'k', now: NOW });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('signature-invalid');
  });
});
