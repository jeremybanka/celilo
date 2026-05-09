import { describe, expect, test } from 'bun:test';
import { compareVersions } from './system-doctor';

describe('compareVersions', () => {
  test('detects ascending major/minor/patch', () => {
    expect(compareVersions('1.0.0', '2.0.0')).toBe(-1);
    expect(compareVersions('1.0.0', '1.1.0')).toBe(-1);
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1);
  });

  test('detects descending major/minor/patch', () => {
    expect(compareVersions('2.0.0', '1.0.0')).toBe(1);
    expect(compareVersions('1.1.0', '1.0.0')).toBe(1);
    expect(compareVersions('1.0.1', '1.0.0')).toBe(1);
  });

  test('treats equal versions as equal', () => {
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('0.1.9', '0.1.9')).toBe(0);
  });

  test('catches the canonical drift case (loaded < workspace)', () => {
    // The case that triggered #2 in the first place: globally-installed
    // 0.1.8 vs. workspace 0.1.9.
    expect(compareVersions('0.1.8', '0.1.9')).toBe(-1);
  });

  test('treats missing trailing segments as zeros', () => {
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.0', '1.0.1')).toBe(-1);
  });

  test('strips a leading v prefix', () => {
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0);
  });
});
