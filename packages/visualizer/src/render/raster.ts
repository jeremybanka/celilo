// Pure software rasterizer: draw a finished Race onto an ImageLike. Used for
// headless golden/verification renders. The interactive UI draws to a real
// <canvas> (with glow) instead, but shares the same geometry semantics.

import { type ImageLike, cloneImage, setPixel } from '../core/image';
import { DEFAULT_PALETTE, type Palette, type Polyline, type RGB, traceShade } from '../core/types';
import type { Race } from '../sim/lightcycle';

function fillDisc(img: ImageLike, x: number, y: number, r: number, c: RGB): void {
  const r2 = r * r;
  for (let dy = -r; dy <= r; dy++) {
    const yy = y + dy;
    if (yy < 0 || yy >= img.height) continue;
    for (let dx = -r; dx <= r; dx++) {
      const xx = x + dx;
      if (xx < 0 || xx >= img.width) continue;
      if (dx * dx + dy * dy <= r2) setPixel(img, xx, yy, c);
    }
  }
}

function strokeRing(img: ImageLike, x: number, y: number, r: number, c: RGB): void {
  // 1px-ish ring: pixels whose radius is within [r-1, r].
  const lo = (r - 1) * (r - 1);
  const hi = r * r;
  for (let dy = -r; dy <= r; dy++) {
    const yy = y + dy;
    if (yy < 0 || yy >= img.height) continue;
    for (let dx = -r; dx <= r; dx++) {
      const xx = x + dx;
      if (xx < 0 || xx >= img.width) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 >= lo && d2 <= hi) setPixel(img, xx, yy, c);
    }
  }
}

export function drawTrace(
  img: ImageLike,
  pts: Polyline,
  width = 3,
  color: RGB = DEFAULT_PALETTE.trace,
): void {
  const half = Math.max(1, Math.round(width / 2));
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    if (n === 0) {
      fillDisc(img, x0, y0, half, color);
      continue;
    }
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      fillDisc(img, Math.round(x0 + (x1 - x0) * t), Math.round(y0 + (y1 - y0) * t), half, color);
    }
  }
}

// A rock obstacle: a filled blob with a bright rim and a via, so water (traces)
// visibly parts around it while keeping the PCB texture. `opacity` (0..1) blends
// the whole stone toward the board colour — 0 = invisible, 1 = bold. Colours are
// chosen well clear of the board so the opacity range is actually visible.
export function drawRock(
  img: ImageLike,
  cxf: number,
  cyf: number,
  r: number,
  opacity = 1,
  palette: Palette = DEFAULT_PALETTE,
): void {
  const cx = Math.round(cxf);
  const cy = Math.round(cyf);
  const board = palette.board;
  const blend = (c: RGB): RGB => [
    Math.round(board[0] + (c[0] - board[0]) * opacity),
    Math.round(board[1] + (c[1] - board[1]) * opacity),
    Math.round(board[2] + (c[2] - board[2]) * opacity),
  ];
  fillDisc(img, cx, cy, r, blend(palette.stone)); // stone body
  strokeRing(img, cx, cy, r, blend(palette.trace)); // rim
  strokeRing(img, cx, cy, r - 1, blend(palette.shades[1]));
  strokeRing(img, cx, cy, Math.max(2, r - 4), blend(palette.hatch)); // inner shading
  fillDisc(img, cx, cy, 2, blend(palette.pad)); // centre via
}

// Draw an arbitrary obstacle mask (e.g. letters) as stone: filled body with a
// bright rim on the boundary. `opacity` (0..1) blends toward the board colour.
export function drawObstacleMask(
  img: ImageLike,
  mask: Uint8Array,
  W: number,
  H: number,
  opacity = 1,
  palette: Palette = DEFAULT_PALETTE,
): void {
  const board = palette.board;
  const blend = (c: RGB): RGB => [
    Math.round(board[0] + (c[0] - board[0]) * opacity),
    Math.round(board[1] + (c[1] - board[1]) * opacity),
    Math.round(board[2] + (c[2] - board[2]) * opacity),
  ];
  const body = blend(palette.stone);
  const rim = blend(palette.stoneRim);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!mask[i]) continue;
      const edge =
        (x > 0 && !mask[i - 1]) ||
        (x < W - 1 && !mask[i + 1]) ||
        (y > 0 && !mask[i - W]) ||
        (y < H - 1 && !mask[i + W]);
      setPx(img, x, y, edge ? rim : body);
    }
  }
}

// Cross-hatched ground pour: dim diagonal hatch lines in the regions the obstacle
// map (`blocked` = copper dilated by clearance) leaves free. Mimics a real board's
// hatched copper fill around the routing.
export function drawGroundFill(
  img: ImageLike,
  blocked: Uint8Array,
  W: number,
  H: number,
  palette: Palette = DEFAULT_PALETTE,
  gap = 12,
): void {
  const color = palette.hatch;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (blocked[y * W + x]) continue;
      if ((x + y) % gap === 0 || (x - y + H) % gap === 0) setPx(img, x, y, color);
    }
  }
}

// Draw a component: a body outline (silkscreen-ish) and a bright pad at each pin.
export function drawComponent(
  img: ImageLike,
  body: [number, number, number, number],
  pins: Array<{ pos: [number, number] }>,
  palette: Palette = DEFAULT_PALETTE,
): void {
  const [x0, y0, x1, y1] = body;
  for (let x = x0; x <= x1; x++) {
    setPx(img, x, y0, palette.trace);
    setPx(img, x, y1, palette.trace);
  }
  for (let y = y0; y <= y1; y++) {
    setPx(img, x0, y, palette.trace);
    setPx(img, x1, y, palette.trace);
  }
  for (const p of pins) {
    fillDisc(img, p.pos[0], p.pos[1], 3, palette.pad);
    strokeRing(img, p.pos[0], p.pos[1], 2, palette.board);
  }
}

function setPx(img: ImageLike, x: number, y: number, c: RGB): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  setPixel(img, x, y, c);
}

export interface RenderOptions {
  showJunctions?: boolean;
  palette?: Palette;
}

// A proper PCB junction node sized by the trace width: a bright pad with a ring.
// Impact nodes (a rider crashed into a trace) get a larger ring to read as a tie.
export function drawNode(
  img: ImageLike,
  x: number,
  y: number,
  w: number,
  impact: boolean,
  palette: Palette = DEFAULT_PALETTE,
): void {
  const pad = w + 2;
  const ring = w + (impact ? 5 : 3);
  strokeRing(img, x, y, ring, palette.trace);
  fillDisc(img, x, y, pad, palette.pad);
  strokeRing(img, x, y, Math.max(1, w - 1), palette.board); // small dark centre (via look)
}

// Draw the finished race over a copy of the base board.
export function renderRaceFinal(base: ImageLike, race: Race, opts: RenderOptions = {}): ImageLike {
  const { showJunctions = true, palette = DEFAULT_PALETTE } = opts;
  const img = cloneImage(base);

  for (const c of race.cycles) {
    if (c.corners.length >= 2) drawTrace(img, c.corners, c.traceW, traceShade(c.traceW, palette));
  }

  if (showJunctions) {
    for (const j of race.junctions) drawNode(img, j.at[0], j.at[1], j.w, false, palette);
    for (const j of race.impacts) drawNode(img, j.at[0], j.at[1], j.w, true, palette);
  }
  return img;
}
