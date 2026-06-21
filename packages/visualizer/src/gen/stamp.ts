// Obstacle-map stamping helpers shared by the board + diagram generators: paint
// filled discs / rectangles / dilated polylines into a W×H Uint8Array occupancy
// grid so the autorouter routes around already-placed copper.

import type { Polyline } from '../core/types';

export function discInto(
  m: Uint8Array,
  W: number,
  H: number,
  x: number,
  y: number,
  r: number,
): void {
  const r2 = r * r;
  for (let dy = -r; dy <= r; dy++) {
    const yy = y + dy;
    if (yy < 0 || yy >= H) continue;
    for (let dx = -r; dx <= r; dx++) {
      const xx = x + dx;
      if (xx < 0 || xx >= W || dx * dx + dy * dy > r2) continue;
      m[yy * W + xx] = 1;
    }
  }
}

export function rectInto(
  m: Uint8Array,
  W: number,
  H: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): void {
  for (let y = Math.max(0, y0); y <= Math.min(H - 1, y1); y++)
    for (let x = Math.max(0, x0); x <= Math.min(W - 1, x1); x++) m[y * W + x] = 1;
}

export function stampLineInto(m: Uint8Array, W: number, H: number, pts: Polyline, r: number): void {
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
    for (let k = 0; k <= n; k++) {
      const t = k / Math.max(1, n);
      discInto(m, W, H, Math.round(ax + (bx - ax) * t), Math.round(ay + (by - ay) * t), r);
    }
  }
}
