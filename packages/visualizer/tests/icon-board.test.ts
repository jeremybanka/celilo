import { describe, expect, it } from 'bun:test';
import { generateIconBoard } from '../src/gen/icon-board';

const W = 960;
const H = 480;
const COUNT = 16;

/**
 * Computed ONCE at module scope, deliberately — do not inline these back into
 * the tests.
 *
 * `generateIconBoard` is expensive by nature: rejection-sampling placement (up
 * to `count * 80` tries), two W*H obstacle grids, then trace routing. It costs
 * ~540ms on a dev Mac and ~4000ms on the CI runner. Bun's default per-test
 * budget is 5000ms, so a test that calls it even once sits at ~80% of its
 * timeout on CI and flakes under load — which is exactly what happened, on a PR
 * that touched nothing in this package.
 *
 * The three tests below assert different properties of the SAME deterministic
 * result, so calling it per-test bought nothing and cost a timeout race. The
 * determinism test legitimately needs two calls; those are hoisted too, since
 * two calls in one test would exceed the budget outright.
 */
const BOARD = generateIconBoard(W, H, COUNT, { chipSize: 64, seed: 3 });
const DET_A = generateIconBoard(W, H, COUNT, { chipSize: 64, seed: 9 });
const DET_B = generateIconBoard(W, H, COUNT, { chipSize: 64, seed: 9 });

describe('generateIconBoard', () => {
  it('places the requested chips without overlap, in bounds', () => {
    const r = BOARD;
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
    expect(BOARD.traces.length).toBeGreaterThan(0);
    expect(BOARD.events.length).toBeGreaterThan(0);
  });

  it('chip index maps back to the caller item order', () => {
    expect(BOARD.chips.map((c) => c.index)).toEqual([...Array(COUNT).keys()]);
  });

  it('is deterministic for a fixed seed', () => {
    // A different seed from BOARD on purpose: this asserts same-seed-same-output
    // generally, not a property of the one board the other tests share.
    expect(JSON.stringify(DET_A.chips)).toBe(JSON.stringify(DET_B.chips));
    expect(JSON.stringify(DET_A.traces)).toBe(JSON.stringify(DET_B.traces));
  });
});
