/**
 * Unit tests for the version-change classifier used by `module update`'s
 * registry-sweep mode.
 */

import { describe, expect, test } from 'bun:test';
import { classifyVersionChange } from './module-upgrade';

describe('classifyVersionChange', () => {
  test('identical versions are up-to-date', () => {
    expect(classifyVersionChange('1.0.0', '1.0.0')).toBe('up-to-date');
    expect(classifyVersionChange('1.0.0+3', '1.0.0+3')).toBe('up-to-date');
    expect(classifyVersionChange('2.4.7+5', '2.4.7+5')).toBe('up-to-date');
  });

  test('major bump → breaking', () => {
    expect(classifyVersionChange('1.0.0+3', '2.0.0+1')).toBe('major');
    expect(classifyVersionChange('1.5.9', '2.0.0')).toBe('major');
    // Even a tiny step into the next major counts as breaking; the
    // operator decides whether to take it.
    expect(classifyVersionChange('1.0.0+9', '2.0.0+0')).toBe('major');
  });

  test('minor bump → non-breaking', () => {
    expect(classifyVersionChange('1.0.0+3', '1.1.0+1')).toBe('minor');
    expect(classifyVersionChange('2.5.0', '2.6.0')).toBe('minor');
  });

  test('patch bump → non-breaking', () => {
    expect(classifyVersionChange('1.0.0+3', '1.0.1+1')).toBe('patch');
    expect(classifyVersionChange('2.5.7', '2.5.8')).toBe('patch');
  });

  test('revision-only bump (+N) → patch (non-breaking)', () => {
    // Exact case the user is hitting today: same code, fresh publish.
    expect(classifyVersionChange('1.0.0+3', '1.0.0+4')).toBe('patch');
    expect(classifyVersionChange('namecheap-1.0.0', 'namecheap-1.0.0+5')).not.toBe('major');
    expect(classifyVersionChange('3.1.0+0', '3.1.0+9')).toBe('patch');
  });

  test('installed ahead of registry → ahead (skip silently)', () => {
    // Operator pushed locally without publishing — registry is stale.
    expect(classifyVersionChange('2.0.0+1', '1.5.0+9')).toBe('ahead');
    expect(classifyVersionChange('1.0.1', '1.0.0')).toBe('ahead');
    expect(classifyVersionChange('1.0.0+5', '1.0.0+3')).toBe('ahead');
  });

  test('tolerates `v` / `=` prefixes', () => {
    expect(classifyVersionChange('v1.0.0+3', 'v1.0.0+4')).toBe('patch');
    expect(classifyVersionChange('=1.0.0', '=1.1.0')).toBe('minor');
  });

  test('missing patch / revision segments default to 0', () => {
    expect(classifyVersionChange('1.0', '1.0.1')).toBe('patch');
    expect(classifyVersionChange('1.0', '2.0')).toBe('major');
    expect(classifyVersionChange('1.0.0', '1.0.0+1')).toBe('patch');
  });
});
