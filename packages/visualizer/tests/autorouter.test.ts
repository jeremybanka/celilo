import { describe, expect, it } from 'bun:test';
import { autoroute } from '../src/core/autorouter';
import type { Point, Polyline } from '../src/core/types';

// clear(x,y): in-bounds AND no copper within `clearance` of (x,y).
function clearFromCopper(copper: Uint8Array, W: number, H: number, clearance: number) {
  return (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= W || y >= H) return false;
    for (let dy = -clearance; dy <= clearance; dy++)
      for (let dx = -clearance; dx <= clearance; dx++) {
        if (dx * dx + dy * dy > clearance * clearance) continue;
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < W && yy < H && copper[yy * W + xx]) return false;
      }
    return true;
  };
}

function segmentsAre45or90(path: Polyline): boolean {
  for (let i = 0; i < path.length - 1; i++) {
    const dx = path[i + 1][0] - path[i][0];
    const dy = path[i + 1][1] - path[i][1];
    if (dx === 0 || dy === 0) continue; // H or V
    if (Math.abs(Math.abs(dx) - Math.abs(dy)) > 1) return false; // not ~45°
  }
  return true;
}

const corners = (path: Polyline): number => Math.max(0, path.length - 2);

function routed(path: Polyline | null): Polyline {
  if (!path) throw new Error('expected autoroute to find a path, got null');
  return path;
}

describe('autorouter', () => {
  it('finds a 45/90 path across open space', () => {
    const W = 64;
    const H = 64;
    const clear = clearFromCopper(new Uint8Array(W * H), W, H, 6);
    const path = routed(autoroute([10, 10], [50, 50], clear, W, H, { clearance: 6 }));
    expect(segmentsAre45or90(path)).toBe(true);
    expect(path[0]).toEqual([10, 10]);
    expect(path[path.length - 1]).toEqual([50, 50]);
  });

  it('returns null when the corridor is fully walled', () => {
    const W = 64;
    const H = 64;
    const copper = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 30; x <= 34; x++) copper[y * W + x] = 1; // full-height wall
    const clear = clearFromCopper(copper, W, H, 6);
    const path = autoroute([10, 32], [54, 32], clear, W, H, { clearance: 6 });
    expect(path).toBeNull();
  });

  it('keeps the routed path clear of copper (except near endpoints)', () => {
    const W = 80;
    const H = 80;
    const copper = new Uint8Array(W * H);
    for (let y = 25; y <= 55; y++) for (let x = 38; x <= 42; x++) copper[y * W + x] = 1; // a block to route around
    const clearance = 6;
    const clear = clearFromCopper(copper, W, H, clearance);
    const path = routed(autoroute([10, 40], [70, 40], clear, W, H, { clearance }));

    const A: Point = [10, 40];
    const B: Point = [70, 40];
    const nearEp = (x: number, y: number) =>
      Math.hypot(x - A[0], y - A[1]) < clearance + 9 ||
      Math.hypot(x - B[0], y - B[1]) < clearance + 9;
    let minDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < path.length - 1; i++) {
      const [ax, ay] = path[i];
      const [bx, by] = path[i + 1];
      const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
      for (let s = 0; s <= steps; s++) {
        const x = Math.round(ax + ((bx - ax) * s) / Math.max(1, steps));
        const y = Math.round(ay + ((by - ay) * s) / Math.max(1, steps));
        if (nearEp(x, y)) continue;
        for (let yy = 25; yy <= 55; yy++)
          for (let xx = 38; xx <= 42; xx++) minDist = Math.min(minDist, Math.hypot(x - xx, y - yy));
      }
    }
    expect(minDist).toBeGreaterThanOrEqual(clearance);
  });

  it('turbulence=0 yields no more corners than turbulence=1', () => {
    const W = 80;
    const H = 80;
    const clear = clearFromCopper(new Uint8Array(W * H), W, H, 6);
    const calm = routed(
      autoroute([10, 10], [70, 40], clear, W, H, { clearance: 6, turbulence: 0 }),
    );
    const wild = routed(
      autoroute([10, 10], [70, 40], clear, W, H, { clearance: 6, turbulence: 1 }),
    );
    expect(corners(calm)).toBeLessThanOrEqual(corners(wild));
  });
});
