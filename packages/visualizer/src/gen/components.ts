// Component footprints + placement. A component is a body rectangle plus pins
// (a pad position and the outward direction a trace should leave it). Pure; the
// board generator stamps bodies/pads as copper so the autorouter routes around
// them, and routes nets between pins.

import type { Rng } from '../core/rng';
import type { BBox, Point } from '../core/types';

export interface Pin {
  pos: Point; // pad centre
  dir: Point; // outward heading a trace should leave the pin
}

export type CompKind = 'dip' | 'quad' | 'connector' | 'passive';

export interface Component {
  kind: CompKind;
  body: BBox; // the chip body rectangle (x0,y0,x1,y1)
  bbox: BBox; // body + pads, used for collision
  pins: Pin[];
}

const PITCH = 16; // pin spacing — kept > endpoint carve radius so pins stay distinct
const PAD_OFF = 9; // pad distance outside the body edge

function bboxOfPins(body: BBox, pins: Pin[], pad = 5): BBox {
  let [x0, y0, x1, y1] = body;
  for (const p of pins) {
    x0 = Math.min(x0, p.pos[0] - pad);
    y0 = Math.min(y0, p.pos[1] - pad);
    x1 = Math.max(x1, p.pos[0] + pad);
    y1 = Math.max(y1, p.pos[1] + pad);
  }
  return [x0, y0, x1, y1];
}

// dual-row IC (DIP-style): pins on the left and right edges.
function dip(cx: number, cy: number, perSide: number): Component {
  const halfW = 15;
  const h = perSide * PITCH;
  const top = cy - h / 2;
  const body: BBox = [
    Math.round(cx - halfW),
    Math.round(top),
    Math.round(cx + halfW),
    Math.round(top + h),
  ];
  const pins: Pin[] = [];
  for (let i = 0; i < perSide; i++) {
    const py = Math.round(top + (i + 0.5) * PITCH);
    pins.push({ pos: [Math.round(cx - halfW - PAD_OFF), py], dir: [-1, 0] });
    pins.push({ pos: [Math.round(cx + halfW + PAD_OFF), py], dir: [1, 0] });
  }
  return { kind: 'dip', body, bbox: bboxOfPins(body, pins), pins };
}

// quad IC (QFP-style): pins on all four edges.
function quad(cx: number, cy: number, perSide: number): Component {
  const half = (perSide * PITCH) / 2;
  const body: BBox = [
    Math.round(cx - half),
    Math.round(cy - half),
    Math.round(cx + half),
    Math.round(cy + half),
  ];
  const pins: Pin[] = [];
  for (let i = 0; i < perSide; i++) {
    const off = Math.round(-half + (i + 0.5) * PITCH);
    pins.push({ pos: [Math.round(cx + off), Math.round(cy - half - PAD_OFF)], dir: [0, -1] });
    pins.push({ pos: [Math.round(cx + off), Math.round(cy + half + PAD_OFF)], dir: [0, 1] });
    pins.push({ pos: [Math.round(cx - half - PAD_OFF), Math.round(cy + off)], dir: [-1, 0] });
    pins.push({ pos: [Math.round(cx + half + PAD_OFF), Math.round(cy + off)], dir: [1, 0] });
  }
  return { kind: 'quad', body, bbox: bboxOfPins(body, pins), pins };
}

// header/connector: one row of pins exiting one direction.
function connector(cx: number, cy: number, count: number, exit: Point): Component {
  const span = count * PITCH;
  const pins: Pin[] = [];
  const horizontalRow = exit[1] !== 0; // pins exit up/down => row runs horizontally
  for (let i = 0; i < count; i++) {
    const off = Math.round(-span / 2 + (i + 0.5) * PITCH);
    const pos: Point = horizontalRow ? [cx + off, cy] : [cx, cy + off];
    pins.push({ pos, dir: exit });
  }
  // a thin body bar behind the pins
  const body: BBox = horizontalRow
    ? [
        Math.round(cx - span / 2),
        cy - exit[1] * 6 - 3,
        Math.round(cx + span / 2),
        cy - exit[1] * 6 + 3,
      ]
    : [
        cx - exit[0] * 6 - 3,
        Math.round(cy - span / 2),
        cx - exit[0] * 6 + 3,
        Math.round(cy + span / 2),
      ];
  const nb: BBox = [
    Math.min(body[0], body[2]),
    Math.min(body[1], body[3]),
    Math.max(body[0], body[2]),
    Math.max(body[1], body[3]),
  ];
  return { kind: 'connector', body: nb, bbox: bboxOfPins(nb, pins), pins };
}

// two-pad passive (resistor/cap).
function passive(cx: number, cy: number, horiz: boolean): Component {
  const g = 12;
  const pins: Pin[] = horiz
    ? [
        { pos: [cx - g, cy], dir: [-1, 0] },
        { pos: [cx + g, cy], dir: [1, 0] },
      ]
    : [
        { pos: [cx, cy - g], dir: [0, -1] },
        { pos: [cx, cy + g], dir: [0, 1] },
      ];
  const body: BBox = horiz ? [cx - 5, cy - 4, cx + 5, cy + 4] : [cx - 4, cy - 5, cx + 4, cy + 5];
  return { kind: 'passive', body, bbox: bboxOfPins(body, pins), pins };
}

const overlaps = (a: BBox, b: BBox, gap: number): boolean =>
  a[0] - gap < b[2] && a[2] + gap > b[0] && a[1] - gap < b[3] && a[3] + gap > b[1];

export interface PlaceOptions {
  count?: number;
  gap?: number; // min spacing between components
  forbid?: (bbox: BBox) => boolean; // e.g. avoid existing board copper
}

// Place a varied mix of components without overlap (and outside `forbid` regions).
export function placeComponents(
  W: number,
  H: number,
  rng: Rng,
  opts: PlaceOptions = {},
): Component[] {
  const { count = 14, gap = 10, forbid } = opts;
  const margin = 16;
  const placed: Component[] = [];
  let tries = 0;
  while (placed.length < count && tries < count * 30) {
    tries++;
    const cx = rng.int(margin + 30, W - margin - 30);
    const cy = rng.int(margin + 30, H - margin - 30);
    const roll = rng.next();
    let c: Component;
    if (roll < 0.34) c = dip(cx, cy, rng.int(3, 6));
    else if (roll < 0.6) c = quad(cx, cy, rng.int(3, 5));
    else if (roll < 0.82)
      c = connector(
        cx,
        cy,
        rng.int(3, 6),
        [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ][rng.int(0, 3)] as Point,
      );
    else c = passive(cx, cy, rng.next() < 0.5);

    const [x0, y0, x1, y1] = c.bbox;
    if (x0 < margin || y0 < margin || x1 > W - margin || y1 > H - margin) continue;
    if (placed.some((p) => overlaps(p.bbox, c.bbox, gap))) continue;
    if (forbid?.(c.bbox)) continue;
    placed.push(c);
  }
  return placed;
}
