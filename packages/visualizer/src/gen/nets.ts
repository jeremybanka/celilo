// Net generation. Two passes:
//  1) BUSES — when two components present facing pin-rows (one points at the
//     other), wire their aligned pins as an ordered bundle: paired in
//     perpendicular order so members run parallel and never cross. Routed smooth
//     and at a uniform width => a ribbon bus.
//  2) POINT-TO-POINT — remaining pins greedily connect to the nearest free pin
//     on a different component.

import type { Rng } from '../core/rng';
import type { Component, Pin } from './components';

export interface Connection {
  a: Pin;
  b: Pin;
  comp: [number, number];
  bus: boolean;
}

const dist = (a: Pin, b: Pin): number => Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1]);
const dirKey = (d: [number, number]): string => `${d[0]},${d[1]}`;

// pins grouped by outward direction (each group is one edge "row").
function rowsOf(c: Component): Map<string, Pin[]> {
  const m = new Map<string, Pin[]>();
  for (const p of c.pins) {
    const k = dirKey(p.dir);
    const a = m.get(k);
    if (a) a.push(p);
    else m.set(k, [p]);
  }
  return m;
}

export interface NetOptions {
  maxDist?: number;
}

export function buildNets(components: Component[], rng: Rng, opts: NetOptions = {}): Connection[] {
  const { maxDist = 240 } = opts;
  const used = new Set<Pin>();
  const buses: Connection[] = [];

  // --- pass 1: buses between facing rows ---
  for (let ai = 0; ai < components.length; ai++) {
    for (let bi = 0; bi < components.length; bi++) {
      if (bi === ai) continue;
      const rowsB = rowsOf(components[bi]);
      for (const [ka, rowA] of rowsOf(components[ai])) {
        const dA = ka.split(',').map(Number) as [number, number];
        const rowB = rowsB.get(dirKey([-dA[0], -dA[1]]));
        if (!rowB) continue;
        const cA = mean(rowA);
        const cB = mean(rowB);
        const along = (cB[0] - cA[0]) * dA[0] + (cB[1] - cA[1]) * dA[1];
        if (along <= 0 || along > maxDist) continue; // B must be in the direction A points, and near
        // sort both rows along the perpendicular axis and require their extents overlap
        const perp = (p: Pin): number => (dA[0] !== 0 ? p.pos[1] : p.pos[0]);
        const sa = rowA.filter((p) => !used.has(p)).sort((p, q) => perp(p) - perp(q));
        const sb = rowB.filter((p) => !used.has(p)).sort((p, q) => perp(p) - perp(q));
        if (sa.length < 2 || sb.length < 2) continue;
        const overlap =
          Math.min(perp(sa[sa.length - 1]), perp(sb[sb.length - 1])) -
          Math.max(perp(sa[0]), perp(sb[0]));
        if (overlap < 0) continue;
        const n = Math.min(sa.length, sb.length);
        for (let i = 0; i < n; i++) {
          buses.push({ a: sa[i], b: sb[i], comp: [ai, bi], bus: true });
          used.add(sa[i]);
          used.add(sb[i]);
        }
      }
    }
  }

  // --- pass 2: point-to-point for the rest ---
  const free: Array<{ pin: Pin; comp: number }> = [];
  for (let ci = 0; ci < components.length; ci++) {
    for (const pin of components[ci].pins) {
      if (!used.has(pin)) free.push({ pin, comp: ci });
    }
  }
  for (let i = free.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [free[i], free[j]] = [free[j], free[i]];
  }
  const taken = new Array(free.length).fill(false);
  const p2p: Connection[] = [];
  for (let i = 0; i < free.length; i++) {
    if (taken[i]) continue;
    let best = -1;
    let bestD = Number.POSITIVE_INFINITY;
    for (let j = 0; j < free.length; j++) {
      if (taken[j] || j === i || free[j].comp === free[i].comp) continue;
      const d = dist(free[i].pin, free[j].pin);
      if (d < bestD && d <= maxDist) {
        bestD = d;
        best = j;
      }
    }
    if (best >= 0) {
      taken[i] = taken[best] = true;
      p2p.push({
        a: free[i].pin,
        b: free[best].pin,
        comp: [free[i].comp, free[best].comp],
        bus: false,
      });
    }
  }
  p2p.sort((u, v) => dist(u.a, u.b) - dist(v.a, v.b));

  // route buses first (members consecutively so they pack parallel), then p2p.
  return [...buses, ...p2p];
}

function mean(pins: Pin[]): [number, number] {
  let x = 0;
  let y = 0;
  for (const p of pins) {
    x += p.pos[0];
    y += p.pos[1];
  }
  return [x / pins.length, y / pins.length];
}
