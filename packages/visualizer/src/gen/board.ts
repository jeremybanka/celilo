// board.ts — generate a routed circuit board: place components, build nets, and
// route each net between its pins with the DRC-aware autorouter, accumulating an
// obstacle map so later traces avoid earlier ones. Emits an animation timeline
// (the same SimEvent shape the light-cycle sim uses) so the UI can reveal each
// trace being routed, head-first.

import { autoroute } from '../core/autorouter';
import { type ImageLike, coreMask } from '../core/image';
import { type Rng, mulberry32 } from '../core/rng';
import { DEFAULT_PALETTE, type Palette, type Polyline } from '../core/types';
import type { SimEvent } from '../sim/lightcycle';
import { type Component, placeComponents } from './components';
import { traceToEvents } from './events';
import { buildNets } from './nets';

export interface BoardOptions {
  seed?: number;
  components?: number;
  clearance?: number;
  step?: number;
  turbulence?: number;
  maxDist?: number;
  keepExisting?: boolean;
  brightPct?: number;
}

export interface RoutedTrace {
  pts: Polyline;
  w: number;
}

export interface BoardResult {
  W: number;
  H: number;
  components: Component[];
  traces: RoutedTrace[];
  events: SimEvent[];
  attempted: number;
  buses: number; // bus members routed
  blocked: Uint8Array; // final obstacle map (copper dilated by clearance) for ground-fill
}

const discInto = (m: Uint8Array, W: number, H: number, x: number, y: number, r: number): void => {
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
};

const rectInto = (
  m: Uint8Array,
  W: number,
  H: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): void => {
  for (let y = Math.max(0, y0); y <= Math.min(H - 1, y1); y++)
    for (let x = Math.max(0, x0); x <= Math.min(W - 1, x1); x++) m[y * W + x] = 1;
};

function stampLineInto(m: Uint8Array, W: number, H: number, pts: Polyline, r: number): void {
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

const pickW = (rng: Rng, brightPct: number): number => {
  const r = rng.next();
  if (r < brightPct) return 3;
  return (r - brightPct) / (1 - brightPct) < 0.7 ? 1 : 2;
};

export function generateBoard(
  W: number,
  H: number,
  opts: BoardOptions = {},
  base?: ImageLike,
  palette: Palette = DEFAULT_PALETTE,
): BoardResult {
  const {
    seed = 7,
    components = 14,
    clearance = 4,
    step = 2,
    turbulence = 0.15,
    maxDist = 240,
    keepExisting = false,
    brightPct = 0.1,
  } = opts;
  const rng = mulberry32(seed);

  const copper = new Uint8Array(W * H);
  const blocked = new Uint8Array(W * H);
  // seed obstacles from the loaded board's copper (dilated by clearance) so the
  // generated board routes around the existing artwork.
  if (keepExisting && base) {
    const core = coreMask(base, palette);
    for (let i = 0; i < core.length; i++) if (core[i]) copper[i] = 1;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) if (core[y * W + x]) discInto(blocked, W, H, x, y, clearance);
  }

  const forbid = (bb: [number, number, number, number]): boolean => {
    if (!keepExisting || !base) return false;
    for (let y = bb[1]; y <= bb[3]; y += 4)
      for (let x = bb[0]; x <= bb[2]; x += 4)
        if (x >= 0 && y >= 0 && x < W && y < H && blocked[y * W + x]) return true;
    return false;
  };

  const comps = placeComponents(W, H, rng, { count: components, forbid });
  // stamp component bodies + pads into the obstacle map
  for (const c of comps) {
    rectInto(copper, W, H, c.body[0], c.body[1], c.body[2], c.body[3]);
    rectInto(
      blocked,
      W,
      H,
      c.body[0] - clearance,
      c.body[1] - clearance,
      c.body[2] + clearance,
      c.body[3] + clearance,
    );
    for (const p of c.pins) {
      discInto(copper, W, H, p.pos[0], p.pos[1], 3);
      discInto(blocked, W, H, p.pos[0], p.pos[1], 3 + clearance);
    }
  }

  const clear = (x: number, y: number): boolean =>
    x >= clearance &&
    y >= clearance &&
    x < W - clearance &&
    y < H - clearance &&
    !blocked[y * W + x];

  const conns = buildNets(comps, rng, { maxDist });
  const traces: RoutedTrace[] = [];
  const events: SimEvent[] = [];
  let order = 0;
  let buses = 0;
  for (const conn of conns) {
    // bus members route smooth (no turbulence) at a uniform thin width so the
    // bundle reads as a clean parallel ribbon.
    const path = autoroute(conn.a.pos, conn.b.pos, clear, W, H, {
      clearance,
      step,
      turbulence: conn.bus ? 0 : turbulence,
    });
    if (!path) continue;
    const w = conn.bus ? 1 : pickW(rng, brightPct);
    stampLineInto(copper, W, H, path, w);
    stampLineInto(blocked, W, H, path, w + clearance);
    traces.push({ pts: path, w });
    events.push(...traceToEvents(path, w, comps.length + order, order));
    if (conn.bus) buses++;
    order++;
  }

  return { W, H, components: comps, traces, events, attempted: conns.length, buses, blocked };
}
