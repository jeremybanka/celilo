// icon-board.ts — a RANDOM routed board of uniform square "icon" chips: places
// N identical chips without overlap, wires them with the same net builder +
// DRC-aware autorouter the routed-board mode uses, and returns the chip bodies
// (so a widget can overlay a clickable logo on each) plus the paint timeline.
// Pure + DOM-free.

import { autoroute } from '../core/autorouter';
import { type Rng, mulberry32 } from '../core/rng';
import type { BBox, Polyline } from '../core/types';
import type { Component, Pin } from './components';
import { traceToEvents } from './events';
import { buildNets } from './nets';
import { discInto, rectInto, stampLineInto } from './stamp';
import type { SimEvent } from '../sim/lightcycle';

const PAD_OFF = 9; // pad distance outside the chip body edge
const PAD_R = 3;

export interface IconBoardOptions {
  seed?: number;
  chipSize?: number; // square chip side length (px)
  perSide?: number; // pins per chip edge
  gap?: number; // min spacing between chips
  clearance?: number;
  step?: number;
  turbulence?: number;
  maxDist?: number; // max pin-to-pin distance a net will bridge
  inset?: number; // keep chips + routing this far from every edge (a margin)
}

export interface IconBoardChip {
  index: number; // index into the caller's item list
  body: BBox;
  center: [number, number];
  pins: Pin[]; // all pad sites around the chip (used + unused) for drawing
}
export interface IconBoardTrace {
  pts: Polyline;
  w: number;
}
export interface IconBoardResult {
  W: number;
  H: number;
  chips: IconBoardChip[]; // placed chips, in item order
  traces: IconBoardTrace[];
  events: SimEvent[];
  placed: number; // chips actually placed (<= count if the canvas is tight)
}

// a uniform square chip with `perSide` pins on each of its four edges.
function iconChip(cx: number, cy: number, size: number, perSide: number): Component {
  const half = size / 2;
  const body: BBox = [
    Math.round(cx - half),
    Math.round(cy - half),
    Math.round(cx + half),
    Math.round(cy + half),
  ];
  const pins: Pin[] = [];
  const stepAlong = size / perSide;
  for (let i = 0; i < perSide; i++) {
    const off = Math.round(-half + (i + 0.5) * stepAlong);
    pins.push({ pos: [Math.round(cx + off), Math.round(cy - half - PAD_OFF)], dir: [0, -1] });
    pins.push({ pos: [Math.round(cx + off), Math.round(cy + half + PAD_OFF)], dir: [0, 1] });
    pins.push({ pos: [Math.round(cx - half - PAD_OFF), Math.round(cy + off)], dir: [-1, 0] });
    pins.push({ pos: [Math.round(cx + half + PAD_OFF), Math.round(cy + off)], dir: [1, 0] });
  }
  const pad = PAD_OFF + PAD_R + 2;
  const bbox: BBox = [body[0] - pad, body[1] - pad, body[2] + pad, body[3] + pad];
  return { kind: 'quad', body, bbox, pins };
}

const overlaps = (a: BBox, b: BBox, gap: number): boolean =>
  a[0] - gap < b[2] && a[2] + gap > b[0] && a[1] - gap < b[3] && a[3] + gap > b[1];

const pickW = (rng: Rng, brightPct: number): number => {
  const r = rng.next();
  if (r < brightPct) return 3;
  return (r - brightPct) / (1 - brightPct) < 0.7 ? 1 : 2;
};

export function generateIconBoard(
  W: number,
  H: number,
  count: number,
  opts: IconBoardOptions = {},
): IconBoardResult {
  const {
    seed = 7,
    chipSize = 64,
    perSide = 4,
    gap = 18,
    clearance = 4,
    // a coarse router grid keeps this fast on a big full-bleed board (the traces
    // read fine at this scale; finer would route slower with no visible gain).
    step = 6,
    turbulence = 0.15,
    maxDist = Math.round(Math.max(W, H) * 0.4),
    inset = 0,
  } = opts;
  const rng = mulberry32(seed);

  // --- random non-overlapping placement of uniform chips, inside the margin ---
  const edge = Math.max(clearance, Math.round(inset));
  const margin = edge + Math.round(chipSize / 2 + PAD_OFF + PAD_R + 4);
  const comps: Component[] = [];
  let tries = 0;
  while (comps.length < count && tries < count * 80) {
    tries++;
    const cx = rng.int(margin, W - margin);
    const cy = rng.int(margin, H - margin);
    const c = iconChip(cx, cy, chipSize, perSide);
    if (c.bbox[0] < edge || c.bbox[1] < edge || c.bbox[2] > W - edge || c.bbox[3] > H - edge)
      continue;
    if (comps.some((p) => overlaps(p.bbox, c.bbox, gap))) continue;
    comps.push(c);
  }

  // --- stamp chip bodies + pads as obstacles ---
  const copper = new Uint8Array(W * H);
  const blocked = new Uint8Array(W * H);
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
      discInto(copper, W, H, p.pos[0], p.pos[1], PAD_R);
      discInto(blocked, W, H, p.pos[0], p.pos[1], PAD_R + clearance);
    }
  }
  const clear = (x: number, y: number): boolean =>
    x >= edge && y >= edge && x < W - edge && y < H - edge && !blocked[y * W + x];

  // --- random nets, routed around earlier copper ---
  const conns = buildNets(comps, rng, { maxDist });
  const traces: IconBoardTrace[] = [];
  const events: SimEvent[] = [];
  let order = 0;
  for (const conn of conns) {
    const path = autoroute(conn.a.pos, conn.b.pos, clear, W, H, {
      clearance,
      step,
      turbulence: conn.bus ? 0 : turbulence,
      // cap the search so one awkward net can't dominate the wall-clock; an
      // un-routable net just drops (acceptable — it's decorative circuitry).
      maxExpand: 60000,
    });
    if (!path) continue;
    const w = conn.bus ? 1 : pickW(rng, 0.1);
    stampLineInto(copper, W, H, path, w);
    stampLineInto(blocked, W, H, path, w + clearance);
    traces.push({ pts: path, w });
    events.push(...traceToEvents(path, w, comps.length + order, order));
    order++;
  }

  const chips: IconBoardChip[] = comps.map((c, i) => ({
    index: i,
    body: c.body,
    center: [Math.round((c.body[0] + c.body[2]) / 2), Math.round((c.body[1] + c.body[3]) / 2)],
    pins: c.pins,
  }));

  return { W, H, chips, traces, events, placed: comps.length };
}
