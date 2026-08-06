// flow.ts — water/river/falls generator. A downhill velocity field, gently
// meandered by curl-noise and deflected AROUND rock obstacles (cylinder-flow
// style), drives rivulets seeded along the inflow edge.
//
// Two textures from the same field:
//  - "smooth": rivulets follow the continuous field => curvy water (may overlap).
//  - "45/90": rivulets snap each step to the best-aligned free grid direction and
//    keep MIN_CLEAR from every other trace + rock (reusing the occupancy machinery
//    from the light-cycle sim) => clearance-spaced copper traces that still flow.
//
// The generator is an ENGINE: it holds persistent state (field, rocks, and in
// snap mode the accumulating occupancy) and emits one stream at a time. That lets
// a finite run pull a fixed count and an "infinite" run keep pulling until stopped
// — both with correct, accumulating clearance.

import { obstacleInWindow } from '../core/grid';
import { type Rng, mulberry32 } from '../core/rng';
import type { Point, Polyline } from '../core/types';
import type { SimEvent } from '../sim/lightcycle';
import { traceToEvents } from './events';

export type FlowDir = 'falls' | 'river' | 'diagonal';

export interface Rock {
  c: Point;
  r: number;
}

export interface FlowStream {
  pts: Polyline;
  w: number;
}

export interface FlowOptions {
  seed?: number;
  streams?: number;
  rocks?: number;
  dir?: FlowDir;
  brightPct?: number;
  snap?: boolean; // true => 45/90 grid traces with clearance (circuit look)
  clearance?: number; // spacing enforced between traces in snap mode
  obstacleMask?: Uint8Array; // arbitrary obstacle (e.g. letters); replaces circular rocks
  terminateP?: number; // 0..1 chance a rivulet ties off ON a rock/obstacle (45/90 only) and resumes beyond it
  pooling?: number; // 0..1 falls/river: near the outflow edge, slow + spread sideways into a pool
  turbulence?: number; // 0..~0.6 higher-frequency wander added to the flow heading (breaks up uniform runs)
  leeFill?: number; // 0..1 smooth+obstacleMask: fraction of lee seeds used. 1 = fill the obstacle's whole flow-shadow; 0 = none, and the shape merges with its own wake
}

export interface FlowResult {
  W: number;
  H: number;
  rocks: Rock[];
  streams: FlowStream[];
  events: SimEvent[];
}

const PHI = 0.6180339887498949;

const norm = (x: number, y: number): Point => {
  const m = Math.hypot(x, y) || 1;
  return [x / m, y / m];
};

const baseDir = (d: FlowDir): Point =>
  d === 'falls' ? [0, 1] : d === 'river' ? [1, 0] : norm(1, 1);

const potential = (x: number, y: number, s: number): number =>
  Math.sin(x * 0.012 + s) * Math.cos(y * 0.013 - s) +
  0.6 * Math.sin(x * 0.028 + 1.3) * Math.cos(y * 0.022 + 2.1 + s);

function placeRocks(W: number, H: number, rng: Rng, count: number): Rock[] {
  const rocks: Rock[] = [];
  let tries = 0;
  while (rocks.length < count && tries < count * 30) {
    tries++;
    const r = rng.int(16, 46);
    // integer centres — fractional coords break disc stamping + drawing (bad pixel indices)
    const c: Point = [
      rng.int(Math.round(W * 0.12), Math.round(W * 0.88)),
      rng.int(Math.round(H * 0.12), Math.round(H * 0.88)),
    ];
    if (rocks.some((o) => Math.hypot(o.c[0] - c[0], o.c[1] - c[1]) < o.r + r + 18)) continue;
    rocks.push({ c, r });
  }
  return rocks;
}

const GRID = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
].map(([dx, dy]) => ({ dx, dy, ux: dx / Math.hypot(dx, dy), uy: dy / Math.hypot(dx, dy) }));

export interface FlowEngine {
  rocks: Rock[];
  W: number;
  H: number;
  /**
   * Sources just beyond the obstacle's downstream faces, which fill its
   * flow-shadow. Empty unless `obstacleMask` is set. Structural, not density:
   * edge-seeded streams STOP at the obstacle, so without these the shape merges
   * with its own wake and letters can't be read.
   */
  leeSeeds: Point[];
  nextSeed(): Point;
  stream(seed?: Point): FlowStream | null;
}

export function createFlowEngine(W: number, H: number, opts: FlowOptions = {}): FlowEngine {
  const {
    seed = 7,
    rocks: rockCount = 9,
    dir = 'diagonal',
    brightPct = 0.08,
    snap = false,
    clearance = 6,
    obstacleMask,
    terminateP = 0,
    pooling = 0,
    turbulence = 0,
  } = opts;
  const rng = mulberry32(seed);
  const base = baseDir(dir);
  const base0 = Math.atan2(base[1], base[0]);
  // either circular rocks OR an arbitrary obstacle mask (letters). For the mask we
  // precompute a distance field so smooth flow can deflect around ANY shape.
  const rocks = obstacleMask ? [] : placeRocks(W, H, rng, rockCount);
  const INFL = 44;
  const df = obstacleMask ? distanceField(obstacleMask, W, H, INFL) : null;

  // shared "wrap around an obstacle" deflection given an outward normal + proximity.
  const deflect = (vx: number, vy: number, nx: number, ny: number, w: number): [number, number] => {
    const vn = vx * nx + vy * ny;
    let dvx = vx;
    let dvy = vy;
    if (vn < 0) {
      dvx -= w * vn * nx;
      dvy -= w * vn * ny;
    }
    let tx = -ny;
    let ty = nx;
    if (tx * dvx + ty * dvy < 0) {
      tx = ny;
      ty = -nx;
    }
    return [dvx + w * 0.7 * tx, dvy + w * 0.7 * ty];
  };

  const field = (px: number, py: number): Point => {
    // base heading + low-frequency meander + (optional) higher-frequency turbulence
    // that wanders the heading locally so open runs aren't perfectly parallel.
    const turb =
      turbulence > 0
        ? turbulence *
          (Math.sin(px * 0.08 + py * 0.05 + seed * 2) +
            0.5 * Math.sin(px * 0.16 - py * 0.11 + seed * 5))
        : 0;
    const ang = base0 + 0.35 * potential(px, py, seed * 0.013) + turb;
    let vx = Math.cos(ang);
    let vy = Math.sin(ang);
    if (df) {
      const xi = Math.max(1, Math.min(W - 2, Math.round(px)));
      const yi = Math.max(1, Math.min(H - 2, Math.round(py)));
      const d = df[yi * W + xi];
      if (d < INFL) {
        const gx = df[yi * W + xi + 1] - df[yi * W + xi - 1];
        const gy = df[(yi + 1) * W + xi] - df[(yi - 1) * W + xi];
        const gm = Math.hypot(gx, gy);
        if (gm > 1e-3) [vx, vy] = deflect(vx, vy, gx / gm, gy / gm, (INFL - d) / INFL);
      }
    } else {
      for (const rk of rocks) {
        const dx = px - rk.c[0];
        const dy = py - rk.c[1];
        const d = Math.hypot(dx, dy);
        const infl = rk.r + 40;
        if (d >= infl || d < 1e-3) continue;
        [vx, vy] = deflect(
          vx,
          vy,
          dx / d,
          dy / d,
          Math.min(1, Math.max(0, (infl - d) / (infl - rk.r))),
        );
      }
    }
    // pooling: near the outflow edge the flow slows and turns along the edge,
    // spreading into a dense pool (falls => bottom band; river => right band).
    if (pooling > 0 && (dir === 'falls' || dir === 'river')) {
      const extent = dir === 'falls' ? H : W;
      const band = extent * 0.28 * pooling;
      const coord = dir === 'falls' ? py : px;
      const t = Math.max(0, Math.min(1, (coord - (extent - band)) / Math.max(1, band)));
      if (t > 0) {
        // rotate the flow to run ALONG the edge, ramping in fast (sqrt) so streams
        // turn horizontal soon after entering the band and fill it instead of
        // draining. Direction alternates by row (low frequency => coherent runs).
        const tt = Math.sqrt(t);
        const rowKey = dir === 'falls' ? py : px;
        const sideDir = Math.sin(rowKey * 0.03 + seed) >= 0 ? 1 : -1;
        if (dir === 'falls') {
          vx = (1 - tt) * vx + tt * sideDir * 1.2;
          vy *= 1 - tt;
        } else {
          vy = (1 - tt) * vy + tt * sideDir * 1.2;
          vx *= 1 - tt;
        }
      }
    }
    return norm(vx, vy);
  };

  const m = snap ? clearance + 2 : 6;
  const stepLen = 4;
  const maxSteps = Math.ceil((W + H) / stepLen) + 20;

  // snap-mode persistent occupancy (accumulates across stream() calls). One
  // nullable group rather than four, so the snap-only consumers narrow once.
  const grid = snap
    ? {
        occ: new Uint8Array(W * H),
        owner: new Int32Array(W * H).fill(-1),
        ostamp: new Int32Array(W * H),
        staticOcc: new Uint8Array(W * H),
      }
    : null;
  if (grid) {
    if (obstacleMask) grid.staticOcc.set(obstacleMask);
    else for (const rk of rocks) discInto(grid.staticOcc, W, H, rk.c[0], rk.c[1], rk.r);
  }
  const traceW = 1;
  const c = Math.max(0, clearance);
  const recent = 2 * c + stepLen + traceW + 2;
  const margin = c + 1;

  let edgeIdx = 0;
  let order = 0;
  let callN = 0;
  // continuation seeds (queued when a rivulet ties off on an obstacle).
  const pending: Point[] = [];
  // lee seeds: extra sources behind the obstacle to fill its flow-shadow.
  const lee =
    df && obstacleMask
      ? leeSeeds(
          obstacleMask,
          df,
          W,
          H,
          base,
          (snap ? clearance : 0) + 2,
          Math.max(7, clearance + 4),
        )
      : [];
  let leeI = 0;

  // pool seeds: one horizontal source per row of the outflow band, entering from
  // the edge it flows from, so the band fills into a pool (falls=>bottom band).
  const pool: Point[] = [];
  if (pooling > 0 && (dir === 'falls' || dir === 'river')) {
    const extent = dir === 'falls' ? H : W;
    const band = extent * 0.28 * pooling;
    const rowStep = Math.max(8, snap ? 2 * clearance : 11);
    for (let off = rowStep / 2; off < band; off += rowStep) {
      const coord = extent - band + off;
      const sideDir = Math.sin(coord * 0.06 + seed) >= 0 ? 1 : -1;
      if (dir === 'falls') pool.push([sideDir > 0 ? margin : W - margin, Math.round(coord)]);
      else pool.push([Math.round(coord), sideDir > 0 ? margin : H - margin]);
    }
  }
  let poolI = 0;

  const edgeSeed = (): Point => {
    const i = edgeIdx++;
    const frac = (i * PHI) % 1;
    if (dir === 'falls') return [Math.round(m + frac * (W - 2 * m)), m];
    if (dir === 'river') return [m, Math.round(m + frac * (H - 2 * m))];
    return i % 2 === 0
      ? [Math.round(m + frac * (W - 2 * m)), m]
      : [m, Math.round(m + frac * (H - 2 * m))];
  };

  const nextSeed = (): Point => {
    const cont = pending.shift(); // continuations first
    if (cont) return cont;
    callN++;
    // interleave edge inflow with lee seeds (obstacle dark side) and pool seeds
    // (the outflow basin) so all three regions fill together.
    if (pool.length && callN % 3 === 0) return pool[poolI++ % pool.length];
    if (lee.length && callN % 2 === 0) return lee[leeI++ % lee.length];
    return edgeSeed();
  };

  // is a rock/obstacle within radius r of (x,y)? (snap mode only — grid set)
  const staticNearR = (x: number, y: number, r: number): boolean => {
    if (!grid) return false;
    const x0 = Math.max(0, x - r);
    const x1 = Math.min(W - 1, x + r);
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(H - 1, y + r);
    for (let yy = y0; yy <= y1; yy++)
      for (let xx = x0; xx <= x1; xx++) if (grid.staticOcc[yy * W + xx]) return true;
    return false;
  };

  // march along the base flow direction from (x,y) PAST the whole obstacle cluster
  // (requires a sustained clear run, so we don't stop in a gap between strokes),
  // returning a clear point to resume from on the far side (or null if none).
  const beyondRock = (x: number, y: number): Point | null => {
    let px = x;
    let py = y;
    let clearRun = 0;
    for (let k = 0; k < 100; k++) {
      px += base[0] * stepLen;
      py += base[1] * stepLen;
      const rx = Math.round(px);
      const ry = Math.round(py);
      if (rx < margin || ry < margin || rx >= W - margin || ry >= H - margin) return null;
      if (staticNearR(rx, ry, c + 1)) clearRun = 0;
      else if (++clearRun >= 3) return [rx, ry]; // sustained clear => past the cluster
    }
    return null;
  };

  // hard keepout for smooth flow: a stream STOPS here rather than bleeding through.
  // For an obstacle mask (letters) the soft field deflection isn't a barrier, so we
  // also treat the mask itself (via the distance field, with a ~1.5px margin) as a
  // wall — otherwise streams the field can't fully turn drift through the letters.
  const inside = (px: number, py: number): boolean => {
    if (df) {
      const x = Math.round(px);
      const y = Math.round(py);
      return x >= 0 && y >= 0 && x < W && y < H && df[y * W + x] <= 1.5;
    }
    return rocks.some((rk) => Math.hypot(px - rk.c[0], py - rk.c[1]) < rk.r);
  };

  const smoothStream = (s: Point): FlowStream | null => {
    if (inside(s[0], s[1])) return null;
    const pts: Polyline = [[Math.round(s[0]), Math.round(s[1])]];
    let px = s[0];
    let py = s[1];
    for (let k = 0; k < maxSteps; k++) {
      const v = field(px, py);
      const nxp = px + v[0] * stepLen;
      const nyp = py + v[1] * stepLen;
      if (nxp < 0 || nyp < 0 || nxp >= W || nyp >= H) {
        pts.push([
          Math.round(Math.max(0, Math.min(W - 1, nxp))),
          Math.round(Math.max(0, Math.min(H - 1, nyp))),
        ]);
        break;
      }
      if (inside(nxp, nyp)) break;
      px = nxp;
      py = nyp;
      pts.push([Math.round(px), Math.round(py)]);
    }
    if (pts.length < 4) return null;
    return { pts, w: pickW(rng, brightPct) };
  };

  // snap mode only: gridStream is the sole caller and runs only when `grid` is set.
  const blockedAt = (x: number, y: number, self: number, selfStamp: number): boolean =>
    grid
      ? obstacleInWindow(
          grid.occ,
          grid.owner,
          grid.ostamp,
          grid.staticOcc,
          W,
          H,
          x,
          y,
          c,
          self,
          selfStamp,
          recent,
        )
      : false;
  const segClear = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    self: number,
    selfStamp: number,
  ): boolean => {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    const samples = Math.max(1, Math.ceil(n / Math.max(1, c)));
    for (let si = 1; si <= samples; si++) {
      const t = si / samples;
      if (
        blockedAt(Math.round(x0 + (x1 - x0) * t), Math.round(y0 + (y1 - y0) * t), self, selfStamp)
      )
        return false;
    }
    return true;
  };

  const gridStream = (s: Point): FlowStream | null => {
    const id = order; // unique owner per stream
    let sx = Math.round(s[0]);
    let sy = Math.round(s[1]);
    // a blocked seed (e.g. a continuation landing on a trace) slides downstream
    // along the base flow to the next free spot instead of being dropped.
    for (let t = 0; blockedAt(sx, sy, id, 0) && t < 24; t++) {
      sx = Math.round(sx + base[0] * stepLen);
      sy = Math.round(sy + base[1] * stepLen);
      if (sx < margin || sy < margin || sx >= W - margin || sy >= H - margin) return null;
    }
    if (blockedAt(sx, sy, id, 0)) return null;
    let x = sx;
    let y = sy;
    let stampIndex = 0;
    let lastD: { dx: number; dy: number } | null = null;
    let nearRock = false;
    const pts: Polyline = [[x, y]];
    for (let k = 0; k < maxSteps; k++) {
      // terminate-on-rock: when a rivulet first reaches a rock/letter, it may tie
      // off there (a via) and queue a continuation beyond it, instead of skirting.
      if (terminateP > 0) {
        const nearNow = staticNearR(x, y, c + 1);
        if (nearNow && !nearRock) {
          nearRock = true;
          if (rng.next() < terminateP) {
            const cont = beyondRock(x, y);
            if (cont) pending.push(cont);
            break; // stream ends here — its terminus node reads as a via on the rock
          }
        } else if (!nearNow) {
          nearRock = false;
        }
      }
      const want = field(x, y);
      const ranked = GRID.map((g) => ({
        g,
        score:
          g.ux * want[0] +
          g.uy * want[1] +
          (lastD && g.dx === lastD.dx && g.dy === lastD.dy ? 0.15 : 0),
      }))
        .filter((o) => o.score > 0.2)
        .sort((a, b) => b.score - a.score);
      let chosen: { dx: number; dy: number } | null = null;
      let exit = false;
      for (const { g } of ranked) {
        const nx = x + g.dx * stepLen;
        const ny = y + g.dy * stepLen;
        if (nx < margin || ny < margin || nx >= W - margin || ny >= H - margin) {
          exit = true;
          break;
        }
        if (segClear(x, y, nx, ny, id, stampIndex)) {
          chosen = g;
          break;
        }
      }
      if (exit || !chosen) break;
      const nx = x + chosen.dx * stepLen;
      const ny = y + chosen.dy * stepLen;
      if (grid) {
        stampIndex = stampSeg(
          grid.occ,
          grid.owner,
          grid.ostamp,
          W,
          H,
          x,
          y,
          nx,
          ny,
          traceW,
          id,
          stampIndex,
        );
      }
      if (lastD && (chosen.dx !== lastD.dx || chosen.dy !== lastD.dy)) pts.push([x, y]);
      x = nx;
      y = ny;
      lastD = chosen;
    }
    pts.push([x, y]);
    if (pts.length < 3 && Math.hypot(x - sx, y - sy) < stepLen * 2) return null;
    return { pts, w: pickW(rng, brightPct) };
  };

  const stream = (s: Point = nextSeed()): FlowStream | null => {
    const out = snap ? gridStream(s) : smoothStream(s);
    if (out) order++;
    return out;
  };

  return { rocks, W, H, leeSeeds: lee, nextSeed, stream };
}

// finite run: produce up to `streams` rivulets.
export function generateFlow(W: number, H: number, opts: FlowOptions = {}): FlowResult {
  const { streams = 48, dir = 'diagonal', snap = false, leeFill = 1 } = opts;
  const eng = createFlowEngine(W, H, opts);
  const out: FlowStream[] = [];
  const events: SimEvent[] = [];
  let order = 0;
  const add = (st: FlowStream | null): void => {
    if (!st) return;
    out.push(st);
    events.push(...traceToEvents(st.pts, st.w, order, order));
    order++;
  };

  if (snap) {
    // clearance means a finite board holds finite traces. Pull golden-spread
    // seeds and keep going until we've placed `streams` OR the board is full
    // (many consecutive seeds blocked) — so the knob fills to capacity instead
    // of wasting packed seeds, and plateaus naturally at saturation.
    let fails = 0;
    while (out.length < streams && fails < 150) {
      const st = eng.stream();
      if (st) {
        add(st);
        fails = 0;
      } else fails++;
    }
  } else {
    // smooth water: evenly-spread seeds along the inflow edge(s) (overlap is fine,
    // so no saturation — more streams just means denser flow).
    const m = 6;
    const spread = (n: number, lo: number, hi: number): number[] =>
      Array.from({ length: n }, (_, i) => Math.round(lo + ((i + 0.5) / n) * (hi - lo)));
    const seeds: Point[] = [];
    if (dir === 'falls') for (const x of spread(streams, m, W - m)) seeds.push([x, m]);
    else if (dir === 'river') for (const y of spread(streams, m, H - m)) seeds.push([m, y]);
    else {
      const half = Math.ceil(streams / 2);
      for (const x of spread(half, m, W - m)) seeds.push([x, m]);
      for (const y of spread(streams - half, m, H - m)) seeds.push([m, y]);
    }
    for (const s of seeds) add(eng.stream(s));
    // Edge seeds alone leave the obstacle's flow-shadow empty (streams stop AT it),
    // so an obstacle merges with its own wake. The snap branch gets these via
    // nextSeed(); the smooth branch seeds the edge directly, so pull them here.
    // Their count is set by the obstacle's geometry, not the `streams` budget.
    for (const s of thin(eng.leeSeeds, leeFill)) add(eng.stream(s));
  }

  return { W, H, rocks: eng.rocks, streams: out, events };
}

// Keep `frac` of a list, spread evenly across it rather than truncating — a
// Bresenham-style accumulator, so thinning lee seeds thins the whole shadow
// uniformly instead of leaving half the obstacle unfilled.
function thin<T>(items: T[], frac: number): T[] {
  if (frac >= 1) return items;
  if (frac <= 0) return [];
  const out: T[] = [];
  let acc = 0;
  for (const it of items) {
    acc += frac;
    if (acc >= 1) {
      acc -= 1;
      out.push(it);
    }
  }
  return out;
}

function pickW(rng: Rng, brightPct: number): number {
  const r = rng.next();
  if (r < brightPct) return 3;
  return (r - brightPct) / (1 - brightPct) < 0.72 ? 1 : 2;
}

// Chamfer distance transform: distance (px, capped at `cap`) from each cell to the
// nearest set cell in `mask`. Two passes; ~euclidean. Used so smooth flow can
// deflect around an arbitrary obstacle (its gradient points away from the mask).
function distanceField(mask: Uint8Array, W: number, H: number, cap: number): Float32Array {
  const D = new Float32Array(W * H);
  const D1 = 1;
  const D2 = Math.SQRT2;
  for (let i = 0; i < D.length; i++) D[i] = mask[i] ? 0 : cap;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? cap : D[y * W + x]);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let d = D[i];
      d = Math.min(
        d,
        at(x - 1, y) + D1,
        at(x, y - 1) + D1,
        at(x - 1, y - 1) + D2,
        at(x + 1, y - 1) + D2,
      );
      if (d < D[i]) D[i] = d;
    }
  for (let y = H - 1; y >= 0; y--)
    for (let x = W - 1; x >= 0; x--) {
      const i = y * W + x;
      let d = D[i];
      d = Math.min(
        d,
        at(x + 1, y) + D1,
        at(x, y + 1) + D1,
        at(x + 1, y + 1) + D2,
        at(x - 1, y + 1) + D2,
      );
      if (d < D[i]) D[i] = d;
    }
  for (let i = 0; i < D.length; i++) if (D[i] > cap) D[i] = cap;
  return D;
}

// Seed points just outside the DOWNSTREAM (lee) faces of an obstacle mask, so
// streams originate behind the obstacle and fill its flow-shadow — without that,
// the dark lee merges with the obstacle and (for letters) the word can't be read.
// The distance-field gradient is the outward normal; we keep faces whose normal
// points downstream (normal·base > 0) and thin to ~one seed per `spacing`.
function leeSeeds(
  mask: Uint8Array,
  df: Float32Array,
  W: number,
  H: number,
  base: Point,
  margin: number,
  spacing: number,
): Point[] {
  const seeds: Point[] = [];
  const buckets = new Set<string>();
  const out = spacing; // push the seed this far out along the normal (clear of the obstacle)
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (mask[i]) continue; // must be outside the obstacle
      if (!(mask[i - 1] || mask[i + 1] || mask[i - W] || mask[i + W])) continue; // boundary only
      const gx = df[i + 1] - df[i - 1];
      const gy = df[i + W] - df[i - W];
      const gm = Math.hypot(gx, gy);
      if (gm < 1e-3) continue;
      const nx = gx / gm;
      const ny = gy / gm;
      if (nx * base[0] + ny * base[1] <= 0.25) continue; // keep only downstream-facing faces
      const sx = Math.round(x + nx * out);
      const sy = Math.round(y + ny * out);
      if (sx < margin || sy < margin || sx >= W - margin || sy >= H - margin) continue;
      const bk = `${Math.floor(sx / spacing)},${Math.floor(sy / spacing)}`;
      if (buckets.has(bk)) continue;
      buckets.add(bk);
      seeds.push([sx, sy]);
    }
  }
  return seeds;
}

function discInto(m: Uint8Array, W: number, H: number, x: number, y: number, r: number): void {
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

function stampSeg(
  occ: Uint8Array,
  owner: Int32Array,
  ostamp: Int32Array,
  W: number,
  H: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  wHalf: number,
  id: number,
  startStamp: number,
): number {
  let s = startStamp;
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) || 1;
  for (let k = 1; k <= n; k++) {
    const t = k / n;
    const px = Math.round(x0 + (x1 - x0) * t);
    const py = Math.round(y0 + (y1 - y0) * t);
    for (let dy = -wHalf; dy <= wHalf; dy++) {
      const yy = py + dy;
      if (yy < 0 || yy >= H) continue;
      for (let dx = -wHalf; dx <= wHalf; dx++) {
        const xx = px + dx;
        if (xx < 0 || xx >= W) continue;
        const i = yy * W + xx;
        occ[i] = 1;
        owner[i] = id;
        ostamp[i] = s;
      }
    }
    s++;
  }
  return s;
}
