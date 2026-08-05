/**
 * §2.3 — a passing quick tier must never render as a passing full run.
 *
 * This is the requirement the whole menu bar bends around. A green icon over
 * five unevaluated rungs is the failure this tool exists to prevent, at the
 * surface read fastest and most often.
 */

import { describe, expect, test } from 'bun:test';
import { FULL_LADDER_FRESH_MS, ICON_GLYPH, coverageSummary, iconState } from './coverage';
import { type Finding, finding, findingKey } from './findings';
import type { Report } from './index';

const f = (severity: Finding['severity'], suppressedBy: string | null = null): Finding => ({
  ...finding({
    rung: 'resolver',
    key: findingKey('resolver', 'Wi-Fi', 'x'),
    severity,
    title: severity,
  }),
  suppressedBy,
});

function report(over: Partial<Report> = {}): Report {
  return {
    version: 1,
    generatedAt: '',
    rungsEvaluated: ['link'],
    rungsSkipped: [],
    quick: false,
    lastFullRunAt: null,
    rootCause: null,
    findings: [],
    actions: {},
    ...over,
  };
}

const NOW = 1_000_000;

describe('§2.3 — clean is not one state', () => {
  test('a clean QUICK tick with no recent full run is PARTIAL, not clear', () => {
    const state = iconState({
      report: report({ quick: true, rungsSkipped: ['transit', 'fleet'] }),
      lastFullRunAt: null,
      nowMs: NOW,
    });
    expect(state).toBe('partial');
    expect(state).not.toBe('clear');
  });

  test('a clean FULL run is clear', () => {
    expect(iconState({ report: report(), lastFullRunAt: NOW, nowMs: NOW })).toBe('clear');
  });

  test('clear and partial are visually distinct SHAPES, not just colours', () => {
    // A menu bar renders light, dark or monochrome depending on theme. An
    // operator distinguishing coverage by hue alone would be guessing.
    expect(ICON_GLYPH.clear).not.toBe(ICON_GLYPH.partial);
    expect(new Set(Object.values(ICON_GLYPH)).size).toBe(4);
  });
});

describe('coverage decides only between the CLEAN outcomes', () => {
  test('a fault outranks coverage', () => {
    const r = report({ quick: true, rungsSkipped: ['transit'], findings: [f('fault')] });
    expect(iconState({ report: r, lastFullRunAt: null, nowMs: NOW })).toBe('fault');
  });

  test('a warning outranks coverage', () => {
    const r = report({ quick: true, rungsSkipped: ['transit'], findings: [f('warn')] });
    expect(iconState({ report: r, lastFullRunAt: null, nowMs: NOW })).toBe('warn');
  });

  test('a SUPPRESSED fault does not drive the icon — its suppressor does', () => {
    const r = report({ findings: [f('fault', 'link:en0/check:carrier')] });
    expect(iconState({ report: r, lastFullRunAt: NOW, nowMs: NOW })).toBe('clear');
  });
});

describe('a quick tick rides on a RECENT full run, and only a recent one', () => {
  test('recent full run: a clean quick tick is clear', () => {
    const r = report({ quick: true, rungsSkipped: ['transit'] });
    expect(iconState({ report: r, lastFullRunAt: NOW - 60_000, nowMs: NOW })).toBe('clear');
  });

  test('stale full run: back to partial', () => {
    const r = report({ quick: true, rungsSkipped: ['transit'] });
    const stale = NOW - FULL_LADDER_FRESH_MS - 1;
    expect(iconState({ report: r, lastFullRunAt: stale, nowMs: NOW })).toBe('partial');
  });

  test('exactly at the boundary still counts as fresh', () => {
    const r = report({ quick: true, rungsSkipped: ['transit'] });
    const edge = NOW - FULL_LADDER_FRESH_MS;
    expect(iconState({ report: r, lastFullRunAt: edge, nowMs: NOW })).toBe('clear');
  });
});

describe('the summary states the claim in words', () => {
  test('a full run says so', () => {
    expect(coverageSummary({ report: report(), lastFullRunAt: NOW, nowMs: NOW })).toContain(
      'every rung evaluated',
    );
  });

  test('a quick tick names the count it did NOT evaluate, and the age', () => {
    const r = report({ quick: true, rungsSkipped: ['transit', 'fleet'] });
    const text = coverageSummary({ report: r, lastFullRunAt: NOW - 3_600_000, nowMs: NOW });
    expect(text).toContain('2 NOT evaluated');
    expect(text).toContain('1 hour(s) ago');
  });

  test('never having run the full ladder is said outright', () => {
    const r = report({ quick: true, rungsSkipped: ['transit'] });
    expect(coverageSummary({ report: r, lastFullRunAt: null, nowMs: NOW })).toContain('never run');
  });
});
