// runner.ts — high-level race setup: build occupancy from a board image (or a
// blank board), place starts (left|right|top|bottom|upper_left|edges), assign each rider
// a random trace width, and run with a respawn budget. Returns the finished Race
// (cycles, junctions, impacts, and the animation `events` timeline).

import { type ImageLike, coreMask } from '../core/image';
import { type Rng, mulberry32 } from '../core/rng';
import { DEFAULT_PALETTE, type Palette, type Point } from '../core/types';
import { type Cycle, Race } from './lightcycle';

export type StartMode = 'left' | 'right' | 'top' | 'bottom' | 'upper_left' | 'edges';

export interface RaceOptions {
  n?: number;
  seed?: number;
  clearance?: number;
  maxSteps?: number;
  keepExisting?: boolean; // false => ignore the board's copper (blank board)
  respawns?: number;
  startMode?: StartMode;
  brightPct?: number; // 0..1 fraction of riders that are the bright width-3 ones
}

const PHI = 0.6180339887498949; // golden ratio — low-discrepancy spread of spawns

// rider half-width: width 3 is the bright/thick one (rare, `brightPct`); the rest
// are mostly thin (width 1) with some width 2.
const randW = (rng: Rng, brightPct: number): number => {
  const r = rng.next();
  if (r < brightPct) return 3;
  return (r - brightPct) / (1 - brightPct) < 0.65 ? 1 : 2;
};

function makeCycle(pos: Point, d: Point, cid: number, traceW: number): Cycle {
  return {
    x: pos[0],
    y: pos[1],
    d,
    id: cid,
    alive: true,
    corners: [[pos[0], pos[1]]],
    stampIndex: 0,
    traceW,
  };
}

// n start positions spread around the board edge; alternate riders head in at 45.
function edgeStarts(W: number, H: number, n: number): Array<[Point, Point]> {
  const margin = 14;
  const spots: Array<[Point, Point]> = [];
  for (let i = 0; i < n; i++) {
    const side = i % 4;
    const t = (Math.floor(i / 4) + 1) / (Math.floor(n / 4) + 2);
    const diagonal = i % 2 === 1;
    let pos: Point;
    let d: Point;
    if (side === 0) {
      pos = [Math.trunc(W * t), margin];
      d = diagonal ? [1, 1] : [0, 1];
    } else if (side === 1) {
      pos = [Math.trunc(W * (1 - t)), H - margin];
      d = diagonal ? [-1, -1] : [0, -1];
    } else if (side === 2) {
      pos = [margin, Math.trunc(H * t)];
      d = diagonal ? [1, 1] : [1, 0];
    } else {
      pos = [W - margin, Math.trunc(H * (1 - t))];
      d = diagonal ? [-1, -1] : [-1, 0];
    }
    spots.push([pos, d]);
  }
  return spots;
}

type Side = 'left' | 'right' | 'top' | 'bottom';

// n start positions spread along one edge, all heading straight inward.
function sideStarts(W: number, H: number, n: number, side: Side): Array<[Point, Point]> {
  const margin = 14;
  const spots: Array<[Point, Point]> = [];
  for (let i = 0; i < n; i++) {
    const t = (i + 1) / (n + 1);
    if (side === 'left')
      spots.push([
        [margin, Math.trunc(H * t)],
        [1, 0],
      ]);
    else if (side === 'right')
      spots.push([
        [W - margin, Math.trunc(H * t)],
        [-1, 0],
      ]);
    else if (side === 'top')
      spots.push([
        [Math.trunc(W * t), margin],
        [0, 1],
      ]);
    else
      spots.push([
        [Math.trunc(W * t), H - margin],
        [0, -1],
      ]);
  }
  return spots;
}

// a start point along one edge at fraction `frac` of its length, heading inward.
// Using a golden-ratio fraction sequence for successive spawns spreads riders out
// across the edge instead of clustering.
function sideSpawn(W: number, H: number, side: Side, m: number, frac: number): [Point, Point] {
  const along = (lo: number, hi: number) => Math.round(lo + frac * (hi - lo));
  if (side === 'left')
    return [
      [m + 1, along(20, H - 20)],
      [1, 0],
    ];
  if (side === 'right')
    return [
      [W - m - 2, along(20, H - 20)],
      [-1, 0],
    ];
  if (side === 'top')
    return [
      [along(20, W - 20), m + 1],
      [0, 1],
    ];
  return [
    [along(20, W - 20), H - m - 2],
    [0, -1],
  ];
}

export interface RaceResult {
  race: Race;
  cycles: number;
  junctions: number;
  impacts: number;
}

// Run a full race over `img`. Pure + deterministic for a fixed seed.
export function runRace(
  img: ImageLike,
  opts: RaceOptions = {},
  palette: Palette = DEFAULT_PALETTE,
): RaceResult {
  const {
    n = 6,
    seed = 7,
    clearance = 5,
    maxSteps = 600,
    keepExisting = true,
    respawns = 30,
    startMode = 'edges',
    brightPct = 0.1,
  } = opts;

  const W = img.width;
  const H = img.height;
  const occ = keepExisting ? coreMask(img, palette) : null;

  // Deterministic given the seed; only placement + per-rider widths are random.
  const spawnRng = mulberry32(seed);
  const race = new Race(W, H, occ, { clearance, step: 1 });

  const ulStart = (): [Point, Point] => {
    for (let k = 0; k < 30; k++) {
      const px = spawnRng.int(clearance + 2, Math.trunc(W * 0.35));
      const py = spawnRng.int(clearance + 2, Math.trunc(H * 0.35));
      if (!occ || !race.blocked(px, py))
        return [
          [px, py],
          [1, 1],
        ];
    }
    return [
      [clearance + 2, clearance + 2],
      [1, 1],
    ];
  };

  const SIDES: Side[] = ['left', 'right', 'top', 'bottom'];
  const starts: Array<[Point, Point]> =
    startMode === 'upper_left'
      ? Array.from({ length: n }, () => ulStart())
      : startMode === 'edges'
        ? edgeStarts(W, H, n)
        : sideStarts(W, H, n, startMode);

  starts.forEach(([pos, d], cid) => {
    const px = Math.min(Math.max(pos[0], clearance + 1), W - clearance - 2);
    const py = Math.min(Math.max(pos[1], clearance + 1), H - clearance - 2);
    race.addCycle([px, py], d, cid, randW(spawnRng, brightPct));
  });

  // golden-ratio fraction sequence => successive respawns land far apart on the
  // edge instead of clustering. `spawnIdx` advances per respawn attempt.
  let spawnIdx = 0;
  const respawnFn = (nextId: number): Cycle | null => {
    for (let k = 0; k < 20; k++) {
      const frac = (spawnIdx * PHI) % 1;
      spawnIdx += 1;
      let pos: Point;
      let d: Point;
      if (startMode === 'upper_left') {
        [pos, d] = ulStart();
      } else if (startMode === 'edges') {
        [pos, d] = sideSpawn(W, H, SIDES[spawnIdx % 4], clearance, frac);
      } else {
        [pos, d] = sideSpawn(W, H, startMode, clearance, frac);
      }
      if (!race.blocked(pos[0], pos[1])) {
        return makeCycle(pos, d, nextId, randW(spawnRng, brightPct));
      }
    }
    return null;
  };

  race.run(maxSteps, respawns, respawnFn);
  return {
    race,
    cycles: race.cycles.length,
    junctions: race.junctions.length,
    impacts: race.impacts.length,
  };
}
