import { describe, expect, it } from 'bun:test';
import { generateFlow } from '../src/gen/flow';

describe('flow generator', () => {
  it('is deterministic for a fixed seed', () => {
    const a = generateFlow(256, 256, { seed: 13, streams: 30, rocks: 6 });
    const b = generateFlow(256, 256, { seed: 13, streams: 30, rocks: 6 });
    expect(a.streams.length).toBe(b.streams.length);
    expect(a.streams.map((s) => s.pts)).toEqual(b.streams.map((s) => s.pts));
    expect(a.events.length).toBe(b.events.length);
  });

  it('produces streams that flow (multi-point trails)', () => {
    const r = generateFlow(256, 256, { seed: 4, streams: 30, rocks: 6 });
    expect(r.streams.length).toBeGreaterThan(0);
    expect(r.streams.every((s) => s.pts.length >= 4)).toBe(true);
  });

  it('water flows AROUND rocks — no stream rides through a rock interior', () => {
    const r = generateFlow(256, 256, { seed: 7, streams: 40, rocks: 8 });
    let inside = 0;
    for (const s of r.streams)
      for (const [x, y] of s.pts)
        for (const rk of r.rocks) if (Math.hypot(x - rk.c[0], y - rk.c[1]) < rk.r - 1) inside++;
    expect(inside).toBe(0);
  });

  describe('obstacle mask (letters)', () => {
    const W = 256;
    const H = 256;
    const mask = new Uint8Array(W * H);
    for (let y = 100; y < 156; y++) for (let x = 100; x < 156; x++) mask[y * W + x] = 1; // a solid block

    const insideCount = (snap: boolean): number => {
      const r = generateFlow(W, H, {
        seed: 9,
        streams: 60,
        obstacleMask: mask,
        snap,
        clearance: 6,
      });
      let inside = 0;
      for (const s of r.streams)
        for (const [x, y] of s.pts)
          if (x >= 0 && y >= 0 && x < W && y < H && mask[y * W + x]) inside++;
      return inside;
    };

    it('45/90 traces never enter the obstacle (clearance)', () => {
      expect(insideCount(true)).toBe(0);
    });

    it('smooth water deflects around the obstacle', () => {
      // the distance-field gradient steers streams away; a few edge grazes are ok
      expect(insideCount(false)).toBeLessThan(20);
    });

    // Edge-seeded streams STOP at the obstacle, so its downstream shadow only
    // gets water from the lee seeds. Without them the block merges with its own
    // wake into one dark mass and a wordmark can't be read.
    const shadowPoints = (leeFill: number): number => {
      const r = generateFlow(W, H, {
        seed: 9,
        streams: 60,
        dir: 'falls',
        obstacleMask: mask,
        snap: false,
        leeFill,
      });
      let below = 0;
      for (const s of r.streams)
        for (const [x, y] of s.pts) if (x >= 100 && x < 156 && y > 156) below++;
      return below;
    };

    it('smooth water fills the obstacle flow-shadow (lee seeds)', () => {
      // NOT `> 0`: on a board this small the edge streams already graze under the
      // block, so that assertion passes even with the lee seeds disabled and
      // guards nothing. The invariant is that lee seeds measurably ADD fill.
      expect(shadowPoints(1)).toBeGreaterThan(shadowPoints(0) * 1.3);
    });

    it('leeFill thins the shadow fill monotonically', () => {
      expect(shadowPoints(1)).toBeGreaterThan(shadowPoints(0.5));
      expect(shadowPoints(0.5)).toBeGreaterThan(shadowPoints(0));
    });
  });

  it('connect-at-rocks ties streams off shorter at obstacles', () => {
    const opts = {
      seed: 5,
      streams: 50,
      rocks: 14,
      snap: true as const,
      clearance: 5,
      dir: 'diagonal' as const,
    };
    const pathLen = (st: { pts: [number, number][] }): number => {
      let L = 0;
      for (let i = 0; i < st.pts.length - 1; i++)
        L += Math.hypot(st.pts[i + 1][0] - st.pts[i][0], st.pts[i + 1][1] - st.pts[i][1]);
      return L;
    };
    const mean = (r: { streams: { pts: [number, number][] }[] }): number =>
      r.streams.reduce((s, st) => s + pathLen(st), 0) / Math.max(1, r.streams.length);
    const off = generateFlow(384, 384, { ...opts, terminateP: 0 });
    const on = generateFlow(384, 384, { ...opts, terminateP: 1 });
    expect(mean(on)).toBeLessThan(mean(off)); // ties off at the first rock => shorter
  });

  describe('45/90 grid mode (circuit traces)', () => {
    const W = 384;
    const H = 384;
    const r = generateFlow(W, H, { seed: 13, streams: 40, rocks: 6, snap: true, clearance: 6 });

    it('every segment is horizontal, vertical or 45°', () => {
      for (const s of r.streams)
        for (let i = 0; i < s.pts.length - 1; i++) {
          const dx = s.pts[i + 1][0] - s.pts[i][0];
          const dy = s.pts[i + 1][1] - s.pts[i][1];
          expect(dx === 0 || dy === 0 || Math.abs(dx) === Math.abs(dy)).toBe(true);
        }
    });

    it('traces keep clearance — no two different traces share a pixel', () => {
      const owner = new Int32Array(W * H).fill(-1);
      let collisions = 0;
      r.streams.forEach((s, si) => {
        for (let i = 0; i < s.pts.length - 1; i++) {
          const [ax, ay] = s.pts[i];
          const [bx, by] = s.pts[i + 1];
          const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
          for (let k = 0; k <= n; k++) {
            const t = k / Math.max(1, n);
            const idx = Math.round(ay + (by - ay) * t) * W + Math.round(ax + (bx - ax) * t);
            if (owner[idx] >= 0 && owner[idx] !== si) collisions++;
            owner[idx] = si;
          }
        }
      });
      expect(collisions).toBe(0);
    });
  });
});
