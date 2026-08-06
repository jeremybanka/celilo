/**
 * Build-bus match tests. Pure: globMatchPackage + matchesRule +
 * subscribersFor operate on data.
 */

import { describe, expect, test } from 'bun:test';
import { globMatchPackage, matchesRule, subscribersFor } from '../src/build-bus/match';
import type { PublishEvent, Subscriber } from '../src/build-bus/types';

function buildEvent(overrides: Partial<PublishEvent> = {}): PublishEvent {
  return {
    eventId: 'evt-0',
    timestamp: '2026-05-17T12:00:00.000Z',
    registry: 'npm',
    tag: 'latest',
    package: { name: '@celilo/cli', version: '0.4.0' },
    ...overrides,
  };
}

function buildSubscriber(overrides: Partial<Subscriber> = {}): Subscriber {
  return {
    name: 'test',
    url: 'https://example.test/webhook',
    secret: 'k',
    match: {},
    ...overrides,
  };
}

describe('globMatchPackage', () => {
  test('matches the literal name', () => {
    expect(globMatchPackage('@celilo/cli', '@celilo/cli')).toBe(true);
    expect(globMatchPackage('@celilo/cli', '@celilo/e2e')).toBe(false);
  });

  test('* matches one segment (no slashes)', () => {
    expect(globMatchPackage('@celilo/*', '@celilo/cli')).toBe(true);
    expect(globMatchPackage('@celilo/*', '@celilo/e2e')).toBe(true);
    expect(globMatchPackage('@celilo/*', '@celilo/sub/util')).toBe(false);
    expect(globMatchPackage('@celilo/*', '@other/cli')).toBe(false);
  });

  test('** matches across slashes', () => {
    expect(globMatchPackage('@celilo/**', '@celilo/cli')).toBe(true);
    expect(globMatchPackage('@celilo/**', '@celilo/sub/util')).toBe(true);
    expect(globMatchPackage('@celilo/**', '@other/cli')).toBe(false);
  });

  test('* alone is a universal match within a segment', () => {
    expect(globMatchPackage('*', 'lodash')).toBe(true);
    // No slashes allowed by single-star, so a scoped name fails this.
    expect(globMatchPackage('*', '@celilo/cli')).toBe(false);
  });

  test('** alone matches anything', () => {
    expect(globMatchPackage('**', '@celilo/cli')).toBe(true);
    expect(globMatchPackage('**', 'lodash')).toBe(true);
  });

  test('escapes regex metacharacters in the literal portion', () => {
    // `.` is a regex meta; an unescaped pattern would match `npm-cli`
    // for the pattern `npm.cli`. Verify the escaped version doesn't.
    expect(globMatchPackage('npm.cli', 'npm-cli')).toBe(false);
    expect(globMatchPackage('npm.cli', 'npm.cli')).toBe(true);
  });
});

describe('matchesRule', () => {
  test('empty rule matches every event', () => {
    expect(matchesRule(buildEvent(), {})).toBe(true);
  });

  test('registry mismatch → no match', () => {
    expect(matchesRule(buildEvent({ registry: 'npm' }), { registry: 'celilo-registry' })).toBe(
      false,
    );
  });

  test('tag mismatch → no match', () => {
    expect(matchesRule(buildEvent({ tag: 'latest' }), { tag: 'alpha' })).toBe(false);
  });

  test('packagePattern mismatch → no match', () => {
    expect(matchesRule(buildEvent(), { packagePattern: '@other/*' })).toBe(false);
  });

  test('all fields match → match', () => {
    expect(
      matchesRule(buildEvent(), {
        registry: 'npm',
        tag: 'latest',
        packagePattern: '@celilo/*',
      }),
    ).toBe(true);
  });

  test('fields AND together', () => {
    // Right registry, wrong tag.
    expect(matchesRule(buildEvent({ tag: 'alpha' }), { registry: 'npm', tag: 'latest' })).toBe(
      false,
    );
  });
});

describe('subscribersFor', () => {
  test('filters out non-matching subscribers', () => {
    const event = buildEvent();
    const subs: Subscriber[] = [
      buildSubscriber({ name: 'sub-a', match: { registry: 'npm' } }),
      buildSubscriber({ name: 'sub-b', match: { registry: 'celilo-registry' } }),
      buildSubscriber({ name: 'sub-c', match: { packagePattern: '@celilo/*' } }),
      buildSubscriber({ name: 'sub-d', match: { packagePattern: '@other/*' } }),
    ];
    const matched = subscribersFor(event, subs);
    expect(matched.map((s) => s.name)).toEqual(['sub-a', 'sub-c']);
  });

  test('empty subscriber list → empty result', () => {
    expect(subscribersFor(buildEvent(), [])).toEqual([]);
  });

  test('all subscribers match when rules are all empty', () => {
    const subs = [
      buildSubscriber({ name: 'a' }),
      buildSubscriber({ name: 'b' }),
      buildSubscriber({ name: 'c' }),
    ];
    expect(subscribersFor(buildEvent(), subs)).toHaveLength(3);
  });
});
