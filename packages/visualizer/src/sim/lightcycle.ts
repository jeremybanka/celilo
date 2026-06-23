// lightcycle.ts — TRON light-cycle trace generator.
// Pure + DOM-free; deterministic given the start positions. Records a per-tick
// `events` timeline so the UI can ANIMATE the bikes laying copper.
//
// Behaviour (conservative wall-follower): a bike goes straight until blocked,
// then hugs the wall; it never crosses any line (another bike's, the board's, or
// its own — only the fresh tail right behind its head is forgiven). When a bike
// can no longer move it TERMINATES, leaving a junction node (an impact node if it
// ran into copper, a capped terminus otherwise; a clean board-edge exit leaves
// no node). Per-bike trace width and the step are fixed; magnetism/lookahead are
// gone — the start direction drives the flow.

import { obstacleInWindow } from '../core/grid';
import type { Mask, Point } from '../core/types';

export const ORTHO: Point[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
export const DIAG: Point[] = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

const sameDir = (a: Point, b: Point): boolean => a[0] === b[0] && a[1] === b[1];
const angle = (d: Point): number => ((Math.atan2(d[1], d[0]) * 180) / Math.PI + 360) % 360;

// Smallest turn between two 8-directions, in degrees (45, 90, ...). Used to
// prefer the most conservative (least) turn when a bike is forced off-straight.
function turnCost(from: Point, to: Point): number {
  const diff = ((((angle(to) - angle(from)) % 360) + 540) % 360) - 180;
  return Math.abs(diff);
}

// Next-direction options: keep straight, or turn ±45 / ±90. Dedup, preserve order.
export function turnOptions(d: Point): Point[] {
  const base = angle(d);
  const seen = new Set<string>();
  const out: Point[] = [];
  for (const delta of [0, 45, -45, 90, -90]) {
    const a = (((base + delta) % 360) * Math.PI) / 180;
    const nx = Math.round(Math.cos(a));
    const ny = Math.round(Math.sin(a));
    if (nx === 0 && ny === 0) continue;
    const k = `${nx},${ny}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push([nx, ny]);
    }
  }
  return out;
}

export interface Cycle {
  x: number;
  y: number;
  d: Point;
  id: number;
  alive: boolean;
  corners: Point[];
  stampIndex: number; // px of trail this cycle has laid — drives own-trail recency
  traceW: number; // this rider's half-width (1..3) — randomised per rider
}

export interface JunctionNode {
  at: Point;
  w: number; // trace half-width of the rider that made it (sizes the node)
}

// A timeline event the UI replays to animate the race.
export type SimEvent =
  | { kind: 'spawn'; t: number; cycle: number; at: Point; dir: Point; w: number }
  | { kind: 'move'; t: number; cycle: number; from: Point; to: Point; dir: Point; w: number }
  | { kind: 'junction'; t: number; cycle: number; at: Point; w: number }
  | { kind: 'impact'; t: number; cycle: number; at: Point; w: number };

export interface RaceParams {
  traceW: number; // default rider half-width (per-rider override via addCycle)
  clearance: number;
  step: number;
}

export class Race {
  readonly W: number;
  readonly H: number;
  // Pre-existing board copper — never exempted (bikes must not ride onto it;
  // touching it is an impact). Bike trails go in `occ`.
  readonly staticOcc: Mask;
  readonly occ: Mask;
  // Per dynamic cell: which cycle laid it (owner, -1 = none) and that cycle's own
  // px-stamp index at lay time (ostamp). Together they make the own-trail
  // exemption PER-BIKE and recency-bounded: a cycle can never ride over another
  // bike's trace, nor its OWN older trail — only the tail behind its own head.
  readonly owner: Int32Array;
  readonly ostamp: Int32Array;
  readonly p: RaceParams;
  private readonly maxRun: number; // safety cap on a single straight run (px/step)

  cycles: Cycle[] = [];
  junctions: JunctionNode[] = [];
  impacts: JunctionNode[] = [];
  events: SimEvent[] = [];
  tick = 0;

  constructor(W: number, H: number, occ: Mask | null, params: Partial<RaceParams> = {}) {
    this.W = W;
    this.H = H;
    this.staticOcc = occ ? occ.slice() : new Uint8Array(W * H);
    this.occ = new Uint8Array(W * H);
    this.owner = new Int32Array(W * H).fill(-1);
    this.ostamp = new Int32Array(W * H);
    this.p = {
      traceW: params.traceW ?? 3,
      clearance: params.clearance ?? 5,
      step: params.step ?? 1,
    };
    this.maxRun = Math.ceil((W + H) / this.p.step) + 2;
  }

  // px of own trail behind the head that stays exempt. Must be wide enough that a
  // bike turning 90° doesn't block on its OWN perpendicular trail at the corner:
  // that trail sits within the clearance window for ~clearance px of travel and
  // itself spans ~clearance px of stamp-age, so ~2*clearance is the floor. Still
  // far smaller than any real self-loop, so it can never hop its own older trail.
  private recentFor(c: Cycle): number {
    return 2 * this.p.clearance + this.p.step + c.traceW + 2;
  }

  private atBorder(x: number, y: number, m = this.p.clearance + 2): boolean {
    return x <= m || y <= m || x >= this.W - 1 - m || y >= this.H - 1 - m;
  }

  // is (x,y), with clearance, off-board or on copper? `self`/`selfStamp`/`recent`
  // identify the asking cycle so its own fresh tail (and only that) is forgiven.
  blocked(x: number, y: number, self = -2, selfStamp = 0, recent = 0): boolean {
    const c = this.p.clearance;
    if (x - c < 0 || y - c < 0 || x + c >= this.W || y + c >= this.H) return true;
    return obstacleInWindow(
      this.occ,
      this.owner,
      this.ostamp,
      this.staticOcc,
      this.W,
      this.H,
      x,
      y,
      c,
      self,
      selfStamp,
      recent,
    );
  }

  // foreign copper (not our own fresh tail) within radius r of (x,y)? Used to tell
  // an impact (crashed into a trace) from a plain dead-end terminus.
  private copperNear(
    x: number,
    y: number,
    self: number,
    selfStamp: number,
    recent: number,
    r: number,
  ): boolean {
    return obstacleInWindow(
      this.occ,
      this.owner,
      this.ostamp,
      this.staticOcc,
      this.W,
      this.H,
      x,
      y,
      r,
      self,
      selfStamp,
      recent,
    );
  }

  // Is the straight path (x0,y0)->(x1,y1) clear for `self`? Samples at <= clearance
  // spacing so a thin line BETWEEN grid steps can't be skipped.
  private clearTo(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    self: number,
    selfStamp: number,
    recent: number,
  ): boolean {
    const dist = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    const samples = Math.max(1, Math.ceil(dist / this.p.clearance));
    for (let s = 1; s <= samples; s++) {
      const t = s / samples;
      const x = Math.round(x0 + (x1 - x0) * t);
      const y = Math.round(y0 + (y1 - y0) * t);
      if (this.blocked(x, y, self, selfStamp, recent)) return false;
    }
    return true;
  }

  private freeRun(
    x: number,
    y: number,
    d: Point,
    self: number,
    selfStamp: number,
    recent: number,
  ): number {
    let n = 0;
    const step = this.p.step;
    let px = x;
    let py = y;
    for (let k = 1; k <= this.maxRun; k++) {
      const nx = x + d[0] * step * k;
      const ny = y + d[1] * step * k;
      if (!this.clearTo(px, py, nx, ny, self, selfStamp, recent)) break;
      n = k;
      px = nx;
      py = ny;
    }
    return n;
  }

  // Stamp the segment (x0,y0)->(x1,y1) as cycle c's copper: occupancy + owner +
  // per-px ostamp, advancing c.stampIndex once per px of travel.
  private stamp(c: Cycle, x0: number, y0: number, x1: number, y1: number): void {
    const w = c.traceW;
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    const brush = (px: number, py: number): void => {
      const ix0 = Math.max(0, px - w);
      const ix1 = Math.min(this.W - 1, px + w);
      const iy0 = Math.max(0, py - w);
      const iy1 = Math.min(this.H - 1, py + w);
      const s = c.stampIndex;
      for (let yy = iy0; yy <= iy1; yy++) {
        const row = yy * this.W;
        for (let xx = ix0; xx <= ix1; xx++) {
          this.occ[row + xx] = 1;
          this.owner[row + xx] = c.id;
          this.ostamp[row + xx] = s;
        }
      }
      c.stampIndex += 1; // exactly one px of travel per entered point
    };
    if (n === 0) {
      brush(x0, y0);
      return;
    }
    // stamp the pixels we ENTER (k=1..n); the start point was laid by the
    // previous move, so we never double-count it (keeps stampIndex == px travelled).
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      brush(Math.round(x0 + (x1 - x0) * t), Math.round(y0 + (y1 - y0) * t));
    }
  }

  // True if copper runs alongside direction d (within the clearance band just to
  // either side, a few steps ahead). The "hug the wall" signal: a forced turn that
  // keeps a wall at its flank is preferred so bikes follow contours and fill space.
  private huggingWall(x: number, y: number, d: Point): boolean {
    const c = this.p.clearance;
    const px = -d[1];
    const py = d[0];
    for (const ahead of [c, c * 2, c * 3]) {
      const ax = x + d[0] * ahead;
      const ay = y + d[1] * ahead;
      for (const sign of [1, -1]) {
        for (let g = c + 1; g <= c + 4; g++) {
          const sx = Math.round(ax + px * sign * g);
          const sy = Math.round(ay + py * sign * g);
          if (sx < 0 || sy < 0 || sx >= this.W || sy >= this.H) continue;
          const i = sy * this.W + sx;
          if (this.occ[i] || this.staticOcc[i]) return true;
        }
      }
    }
    return false;
  }

  addCycle(pos: Point, d: Point, cid: number, traceW: number = this.p.traceW): void {
    const c: Cycle = {
      x: pos[0],
      y: pos[1],
      d,
      id: cid,
      alive: true,
      corners: [[pos[0], pos[1]]],
      stampIndex: 0,
      traceW,
    };
    this.cycles.push(c);
    this.events.push({
      kind: 'spawn',
      t: this.tick,
      cycle: cid,
      at: [pos[0], pos[1]],
      dir: d,
      w: traceW,
    });
  }

  // Record a rider's terminus. A clean board-edge exit leaves no node; otherwise
  // an impact node (it ran into copper) or a capped junction (a dead end).
  private terminate(c: Cycle, impact: boolean): void {
    c.alive = false;
    if (this.atBorder(c.x, c.y)) return; // exits the board edge cleanly
    if (impact) {
      this.impacts.push({ at: [c.x, c.y], w: c.traceW });
      this.events.push({ kind: 'impact', t: this.tick, cycle: c.id, at: [c.x, c.y], w: c.traceW });
    } else {
      this.junctions.push({ at: [c.x, c.y], w: c.traceW });
      this.events.push({
        kind: 'junction',
        t: this.tick,
        cycle: c.id,
        at: [c.x, c.y],
        w: c.traceW,
      });
    }
  }

  stepAll(): boolean {
    let moved = false;
    const { step } = this.p;
    for (const c of this.cycles) {
      if (!c.alive) continue;
      const self = c.id;
      const recent = this.recentFor(c);
      const stamp0 = c.stampIndex; // fixed for this tick's look-ahead decisions

      // Conservative policy: keep going straight while the way is clear. Only when
      // straight is blocked do we consider turning — and then we hug the wall.
      let nd: Point = c.d;
      let run = this.freeRun(c.x, c.y, c.d, self, stamp0, recent);

      if (run <= 0) {
        const cands: { d: Point; run: number; hug: boolean; turn: number }[] = [];
        for (const d of turnOptions(c.d)) {
          if (sameDir(d, c.d)) continue; // straight is the blocked option
          const r = this.freeRun(c.x, c.y, d, self, stamp0, recent);
          if (r <= 0) continue;
          cands.push({ d, run: r, hug: this.huggingWall(c.x, c.y, d), turn: turnCost(c.d, d) });
        }
        if (cands.length === 0) {
          // genuinely cornered — no move could save it. Crash → impact if it ran
          // into copper, else a capped terminus.
          const intoCopper = this.copperNear(c.x, c.y, self, stamp0, recent, this.p.clearance + 2);
          this.terminate(c, intoCopper);
          continue;
        }
        // hug the wall first; then longest run (fill space); then least turn
        // (conservative); then a deterministic order.
        cands.sort(
          (a, b) =>
            Number(b.hug) - Number(a.hug) ||
            b.run - a.run ||
            a.turn - b.turn ||
            b.d[0] - a.d[0] ||
            b.d[1] - a.d[1],
        );
        nd = cands[0].d;
        run = cands[0].run;
      }

      // Travel the whole clear run — until the next wall. Maximises coverage and
      // guarantees no further turn until one is forced.
      let stepsTaken = 0;
      for (let k = 1; k <= run; k++) {
        const nx = c.x + nd[0] * step;
        const ny = c.y + nd[1] * step;
        // re-check against the LIVE tail (c.stampIndex grew as we stamped).
        if (!this.clearTo(c.x, c.y, nx, ny, self, c.stampIndex, recent)) break;
        const fromX = c.x;
        const fromY = c.y;
        this.stamp(c, fromX, fromY, nx, ny);
        if (!sameDir(nd, c.d) && stepsTaken === 0) c.corners.push([c.x, c.y]);
        c.x = nx;
        c.y = ny;
        stepsTaken += 1;
        c.d = nd;
        this.events.push({
          kind: 'move',
          t: this.tick,
          cycle: c.id,
          from: [fromX, fromY],
          to: [nx, ny],
          dir: nd,
          w: c.traceW,
        });
      }
      if (stepsTaken > 0) {
        c.corners.push([c.x, c.y]);
        moved = true;
      }
    }
    return moved;
  }

  run(
    maxSteps: number,
    respawns: number,
    respawnFn: ((nextId: number) => Cycle | null) | null,
  ): void {
    let budget = respawns;
    for (let i = 0; i < maxSteps; i++) {
      this.tick = i;
      // Drip new riders in over time (up to the budget). Conservative riders
      // rarely die, so we don't wait for deaths — we keep launching from the
      // start edge so the budget genuinely controls density. A failed spawn
      // (no free start point yet) doesn't consume budget; we retry next tick.
      let spawned = false;
      if (budget > 0 && respawnFn) {
        const fresh = respawnFn(this.cycles.length);
        if (fresh) {
          this.cycles.push(fresh);
          this.events.push({
            kind: 'spawn',
            t: this.tick,
            cycle: fresh.id,
            at: [fresh.x, fresh.y],
            dir: fresh.d,
            w: fresh.traceW,
          });
          budget -= 1;
          spawned = true;
        }
      }
      const moved = this.stepAll();
      if (!moved && !spawned && this.cycles.every((c) => !c.alive)) break;
    }
    // any still-alive rider ran out of steps: cap it where it stands.
    for (const c of this.cycles) {
      if (c.alive) this.terminate(c, false);
    }
  }
}
