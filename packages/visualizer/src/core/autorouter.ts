// autorouter.ts — DRC-aware A* on a 45/90 grid. Port of the spec pseudocode
// (src-pseudocode/autorouter.ts). Routes a clearance-respecting path from A to B
// that only uses horizontal / vertical / 45° segments, or returns null if no
// clear path exists.
//
// The obstacle model is injected as `clear(x,y)` (true = free to occupy, i.e.
// in-bounds AND >= clearance from all copper). The caller maintains that — e.g.
// a copper mask dilated by clearance — so `clear` is O(1) and the same router
// works whether routing onto a blank board, a loaded board, or around already-
// routed traces. Endpoints are exempt within EP_TOL so a path may touch its pads.

import type { Point, Polyline } from './types';

const EP_TOL = 9;

export interface AutorouteOpts {
  clearance?: number; // only sizes the endpoint carve-out; `clear` already encodes it
  step?: number;
  allowDiag?: boolean;
  bendPenalty?: number;
  turbulence?: number; // 0 calm (few bends) .. 1 whitewater (many bends); overrides bendPenalty
  maxExpand?: number;
}

// Minimal binary min-heap keyed by a numeric priority.
class MinHeap<T> {
  private a: T[] = [];
  constructor(private readonly key: (t: T) => number) {}
  get size(): number {
    return this.a.length;
  }
  push(v: T): void {
    const a = this.a;
    a.push(v);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.key(a[p]) <= this.key(a[i])) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): T | undefined {
    const a = this.a;
    if (a.length === 0) return undefined;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0 && last !== undefined) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let s = i;
        if (l < a.length && this.key(a[l]) < this.key(a[s])) s = l;
        if (r < a.length && this.key(a[r]) < this.key(a[s])) s = r;
        if (s === i) break;
        [a[s], a[i]] = [a[i], a[s]];
        i = s;
      }
    }
    return top;
  }
}

function simplifyCollinear(pts: Point[]): Polyline {
  if (pts.length < 3) return pts;
  const dirn = (a: Point, b: Point): Point => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const n = Math.max(Math.abs(dx), Math.abs(dy)) || 1;
    return [Math.round(dx / n), Math.round(dy / n)];
  };
  const out: Point[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = dirn(out[out.length - 1], pts[i]);
    const b = dirn(pts[i], pts[i + 1]);
    if (a[0] !== b[0] || a[1] !== b[1]) out.push(pts[i]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

export function autoroute(
  A: Point,
  B: Point,
  clear: (x: number, y: number) => boolean,
  W: number,
  H: number,
  opts: AutorouteOpts = {},
): Polyline | null {
  const { clearance = 6, step = 2, allowDiag = true, maxExpand = 200000 } = opts;
  let bendPenalty = opts.bendPenalty ?? 3.0;
  if (opts.turbulence != null) {
    const t = Math.max(0, Math.min(1, opts.turbulence));
    bendPenalty = 9.0 * (1 - t) + 0.2 * t; // calm => many bends penalised; turbulent => bends ~free
  }

  const carveR = EP_TOL + clearance;
  const cr2 = carveR * carveR;
  const inCarve = (x: number, y: number): boolean =>
    (x - A[0]) ** 2 + (y - A[1]) ** 2 <= cr2 || (x - B[0]) ** 2 + (y - B[1]) ** 2 <= cr2;
  const free = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= W || y >= H) return false;
    return inCarve(x, y) || clear(x, y);
  };

  const snap = (p: Point): Point => [
    Math.floor(p[0] / step) * step,
    Math.floor(p[1] / step) * step,
  ];
  const start = snap(A);
  const goal = snap(B);
  const cellAt = (x: number, y: number): number => y * W + x;
  const forcedFree = new Set<number>([cellAt(start[0], start[1]), cellAt(goal[0], goal[1])]);

  const dirs: Point[] = [
    [step, 0],
    [-step, 0],
    [0, step],
    [0, -step],
  ];
  if (allowDiag) dirs.push([step, step], [step, -step], [-step, step], [-step, -step]);
  const NONE = dirs.length; // pseudo-direction for the start node

  // A* over (cell, incoming-direction) states — the turn penalty makes the cost
  // to reach a cell depend on the arrival direction, so direction is part of the
  // state. stateKey packs both; came maps state -> parent state.
  const stateKey = (x: number, y: number, di: number): number =>
    cellAt(x, y) * (dirs.length + 1) + di;
  const cellOf = (sk: number): number => Math.floor(sk / (dirs.length + 1));

  const octile = (x: number, y: number): number => {
    const dx = Math.abs(x - goal[0]);
    const dy = Math.abs(y - goal[1]);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };

  interface Node {
    f: number;
    g: number;
    x: number;
    y: number;
    di: number;
  }
  const open = new MinHeap<Node>((n) => n.f);
  open.push({ f: octile(start[0], start[1]), g: 0, x: start[0], y: start[1], di: NONE });
  const came = new Map<number, number>([[stateKey(start[0], start[1], NONE), -1]]);
  const gcost = new Map<number, number>([[stateKey(start[0], start[1], NONE), 0]]);
  let found = -1;
  let expand = 0;

  while (open.size && expand < maxExpand) {
    const cur = open.pop();
    if (!cur) break;
    const sk = stateKey(cur.x, cur.y, cur.di);
    if ((gcost.get(sk) ?? Number.POSITIVE_INFINITY) < cur.g) continue; // stale heap entry
    if (Math.abs(cur.x - goal[0]) <= step && Math.abs(cur.y - goal[1]) <= step) {
      found = sk;
      break;
    }
    expand++;
    for (let ndi = 0; ndi < dirs.length; ndi++) {
      const [dx, dy] = dirs[ndi];
      const nx = cur.x + dx;
      const ny = cur.y + dy;
      if (!(forcedFree.has(cellAt(nx, ny)) || free(nx, ny))) continue;
      // diagonal: require both orthogonal neighbours free (no corner-cutting through copper)
      if (dx && dy && !(free(cur.x + dx, cur.y) && free(cur.x, cur.y + dy))) continue;
      const seg = Math.hypot(dx, dy);
      const turn = cur.di !== NONE && ndi !== cur.di ? bendPenalty : 0;
      const ng = cur.g + seg + turn;
      const nk = stateKey(nx, ny, ndi);
      if (ng < (gcost.get(nk) ?? Number.POSITIVE_INFINITY)) {
        gcost.set(nk, ng);
        came.set(nk, sk);
        open.push({ f: ng + octile(nx, ny), g: ng, x: nx, y: ny, di: ndi });
      }
    }
  }
  if (found < 0) return null;

  const pts: Point[] = [];
  for (let sk = found; sk >= 0; sk = came.get(sk) ?? -1) {
    const cell = cellOf(sk);
    pts.push([cell % W, Math.floor(cell / W)]);
  }
  pts.reverse();
  pts[0] = A;
  pts[pts.length - 1] = B;
  return simplifyCollinear(pts);
}
