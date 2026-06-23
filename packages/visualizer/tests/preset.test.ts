import { describe, expect, it } from 'bun:test';
import { CELILO_MARK_PRESET, mergeOptions, resolveSeed } from '../src/widget/preset';

describe('resolveSeed', () => {
  it('returns a fixed number unchanged (as uint32)', () => {
    expect(resolveSeed(42)).toBe(42);
    expect(resolveSeed(0)).toBe(0);
  });

  it('coerces a fixed seed to uint32', () => {
    expect(resolveSeed(-1)).toBe(0xffffffff);
    expect(resolveSeed(2 ** 32 + 7)).toBe(7);
  });

  it("'time' and 'random' yield uint32 numbers", () => {
    for (const mode of ['time', 'random'] as const) {
      const s = resolveSeed(mode);
      expect(Number.isInteger(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(0xffffffff);
    }
  });
});

describe('mergeOptions', () => {
  it('returns the preset when given nothing', () => {
    expect(mergeOptions()).toEqual(CELILO_MARK_PRESET);
  });

  it('overrides top-level fields while keeping the rest', () => {
    const o = mergeOptions({ text: 'hello', streams: 99 });
    expect(o.text).toBe('hello');
    expect(o.streams).toBe(99);
    expect(o.font).toBe(CELILO_MARK_PRESET.font);
    expect(o.height).toBe(CELILO_MARK_PRESET.height);
  });

  it('deep-merges a partial pulse block', () => {
    const o = mergeOptions({ pulse: { color: '#ff0000' } });
    expect(o.pulse).toEqual({
      intensity: 0.33,
      density: 0.2,
      color: '#ff0000',
      speed: 0.15,
    });
  });

  it('honors pulse:false and flicker:false', () => {
    const o = mergeOptions({ pulse: false, flicker: false });
    expect(o.pulse).toBe(false);
    expect(o.flicker).toBe(false);
  });

  it('does not mutate the shared preset', () => {
    mergeOptions({ text: 'x', pulse: { color: '#000' } });
    expect(CELILO_MARK_PRESET.text).toBe('celilo');
    expect(CELILO_MARK_PRESET.pulse).toEqual({
      intensity: 0.33,
      density: 0.2,
      color: '#ffffff',
      speed: 0.15,
    });
  });
});
