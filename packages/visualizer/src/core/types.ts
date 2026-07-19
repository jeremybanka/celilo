// Shared geometry + data-model types. Pure; no DOM.

export type RGB = [number, number, number];
export type Point = [number, number]; // [x,y] integer pixel coords
export type Polyline = Point[]; // trace path; segments between consecutive pts
export type BBox = [number, number, number, number]; // x0,y0,x1,y1
export type Segment = [Point, Point];

export interface Palette {
  board: RGB; // background board colour
  trace: RGB; // representative trace / node-ring colour
  pad: RGB; // junction pad colour
  coreMin: number; // 130  — green&blue >= this => trace core (loaded-image masks)
  brightMin: number; // 190  — green&blue >= this => pad/ring (loaded-image masks)
  shades: [RGB, RGB, RGB]; // trace colour by rider width (1/2/3)
  hatch: RGB; // ground-fill hatch colour
  stone: RGB; // rock / letter-obstacle body (fill) colour
  stoneRim: RGB; // rock / letter-obstacle boundary (outline) colour
}

// Dark neon-on-dark theme (the original look).
export const DARK_PALETTE: Palette = {
  board: [4, 40, 46],
  trace: [70, 200, 220],
  pad: [150, 235, 245],
  coreMin: 130,
  brightMin: 190,
  shades: [
    [36, 110, 130], // w1 dim (common)
    [55, 160, 182], // w2 medium
    [150, 236, 250], // w3 bright highlight (rare)
  ],
  hatch: [22, 74, 86],
  stone: [26, 92, 106],
  stoneRim: [70, 200, 220], // was palette.trace
};

// Light theme: dark traces on a pale board (printed-PCB / blueprint feel).
export const LIGHT_PALETTE: Palette = {
  board: [224, 231, 234],
  trace: [40, 120, 145],
  pad: [12, 70, 98],
  coreMin: 130,
  brightMin: 190,
  shades: [
    [150, 180, 192], // w1 low-contrast light
    [70, 128, 150], // w2 medium
    [12, 72, 100], // w3 dark saturated (most prominent)
  ],
  hatch: [200, 214, 220],
  stone: [198, 212, 219],
  stoneRim: [40, 120, 145], // was palette.trace
};

export const DEFAULT_PALETTE = DARK_PALETTE;

// A boolean mask stored row-major, length W*H. 1 = set.
export type Mask = Uint8Array;

// Trace colour by rider width (thicker = more prominent), from the active palette.
export function traceShade(w: number, palette: Palette = DEFAULT_PALETTE): RGB {
  return palette.shades[Math.max(0, Math.min(2, (w | 0) - 1))];
}

export interface Net {
  id: number;
  size: number; // pixel count
  centroid: Point;
  bbox: BBox;
}
