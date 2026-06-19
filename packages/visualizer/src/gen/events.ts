// Shared: convert a routed/flowed polyline into a head-first animation timeline
// (the SimEvent shape the animator consumes). Subdivides long segments so the
// reveal is smooth; tags each path with a unique cycle id and spawn order `t`.

import type { Point, Polyline } from '../core/types';
import type { SimEvent } from '../sim/lightcycle';

export function traceToEvents(
  pts: Polyline,
  w: number,
  id: number,
  order: number,
  sub = 4,
): SimEvent[] {
  const ev: SimEvent[] = [{ kind: 'spawn', t: order, cycle: id, at: pts[0], dir: [1, 0], w }];
  let prev = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const n = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    const steps = Math.max(1, Math.ceil(n / sub));
    const nd: Point = [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])];
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const to: Point = [
        Math.round(a[0] + (b[0] - a[0]) * t),
        Math.round(a[1] + (b[1] - a[1]) * t),
      ];
      ev.push({ kind: 'move', t: order, cycle: id, from: prev, to, dir: nd, w });
      prev = to;
    }
  }
  ev.push({ kind: 'junction', t: order, cycle: id, at: pts[pts.length - 1], w });
  return ev;
}
