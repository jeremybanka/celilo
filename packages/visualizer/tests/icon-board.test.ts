import { describe, expect, it } from 'bun:test';
import { generateIconBoard } from '../src/gen/icon-board';

const W = 960;
const H = 480;
const COUNT = 16;

describe('generateIconBoard', () => {
  it('places the requested chips without overlap, in bounds', () => {
    const r = generateIconBoard(W, H, COUNT, { chipSize: 64, seed: 3 });
    expect(r.placed).toBe(COUNT);
    expect(r.chips.length).toBe(COUNT);
    for (const c of r.chips) {
      expect(c.body[0]).toBeGreaterThanOrEqual(0);
      expect(c.body[1]).toBeGreaterThanOrEqual(0);
      expect(c.body[2]).toBeLessThanOrEqual(W);
      expect(c.body[3]).toBeLessThanOrEqual(H);
    }
    // no two chip bodies overlap
    for (let i = 0; i < r.chips.length; i++) {
      for (let j = i + 1; j < r.chips.length; j++) {
        const a = r.chips[i].body;
        const b = r.chips[j].body;
        const disjoint = a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1];
        expect(disjoint).toBe(true);
      }
    }
  });

  it('routes some circuitry and emits paint events', () => {
    const r = generateIconBoard(W, H, COUNT, { chipSize: 64, seed: 3 });
    expect(r.traces.length).toBeGreaterThan(0);
    expect(r.events.length).toBeGreaterThan(0);
  });

  it('chip index maps back to the caller item order', () => {
    const r = generateIconBoard(W, H, COUNT, { chipSize: 64, seed: 3 });
    expect(r.chips.map((c) => c.index)).toEqual([...Array(COUNT).keys()]);
  });

  it('is deterministic for a fixed seed', () => {
    const a = generateIconBoard(W, H, COUNT, { chipSize: 64, seed: 9 });
    const b = generateIconBoard(W, H, COUNT, { chipSize: 64, seed: 9 });
    expect(JSON.stringify(a.chips)).toBe(JSON.stringify(b.chips));
    expect(JSON.stringify(a.traces)).toBe(JSON.stringify(b.traces));
  });
});
