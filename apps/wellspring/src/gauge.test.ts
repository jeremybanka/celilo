import { describe, expect, test } from 'bun:test';
import { gaugeFrame, gaugeLine } from './gauge';

describe('the gauge', () => {
  test('it is a fixed width and it moves', () => {
    const frames = [0, 1, 2, 3].map((t) => gaugeFrame(t));
    for (const f of frames) expect(f).toHaveLength(46);
    expect(new Set(frames).size).toBeGreaterThan(1);
  });

  test('it bounces rather than wrapping, so motion reads as motion', () => {
    const span = 46 - 4;
    expect(gaugeFrame(0)).toBe(gaugeFrame(span * 2));
    expect(gaugeFrame(span - 1)).not.toBe(gaugeFrame(span + 1));
  });

  test('the line names what is being probed and how much budget is left', () => {
    const line = gaugeLine(3, ['transit', 'fleet'], 4200, 25_800);
    expect(line).toContain('transit, fleet');
    expect(line).toContain('4s elapsed');
    expect(line).toContain('26s budget left');
  });

  test('with nothing active it says so rather than going blank', () => {
    expect(gaugeLine(0, [], 1000, 1000)).toContain('finishing');
  });
});
