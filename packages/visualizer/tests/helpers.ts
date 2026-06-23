// Test helpers: build tiny synthetic boards in-memory, and load fixture PNGs
// from reference-images/ via pngjs for integration/golden tests.

import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { type ImageLike, makeImage, setPixel } from '../src/core/image';
import { DEFAULT_PALETTE, type Point, type RGB } from '../src/core/types';

const TRACE = DEFAULT_PALETTE.trace;
const PAD = DEFAULT_PALETTE.pad;

export function makeSyntheticBoard(w = 64, h = 64): ImageLike {
  return makeImage(w, h, DEFAULT_PALETTE.board);
}

export function hLine(
  img: ImageLike,
  x0: number,
  x1: number,
  y: number,
  color: RGB = TRACE,
  w = 1,
): void {
  for (let x = x0; x <= x1; x++)
    for (let dy = -w + 1; dy < w; dy++) setPixel(img, x, y + dy, color);
}

export function vLine(
  img: ImageLike,
  x: number,
  y0: number,
  y1: number,
  color: RGB = TRACE,
  w = 1,
): void {
  for (let y = y0; y <= y1; y++)
    for (let dx = -w + 1; dx < w; dx++) setPixel(img, x + dx, y, color);
}

export function padDot(img: ImageLike, x: number, y: number, r = 3, color: RGB = PAD): void {
  for (let dy = -r; dy <= r; dy++)
    for (let dx = -r; dx <= r; dx++)
      if (dx * dx + dy * dy <= r * r) setPixel(img, x + dx, y + dy, color);
}

// resolve fixture paths relative to the package root (one level up from tests/)
// so the loader works regardless of the runner's cwd.
const FIXTURE_ROOT = new URL('..', import.meta.url).pathname;

export function loadFixturePNG(path: string): ImageLike {
  const png = PNG.sync.read(readFileSync(FIXTURE_ROOT + path));
  // pngjs gives RGBA already; copy into our ImageLike shape.
  return { data: new Uint8ClampedArray(png.data), width: png.width, height: png.height };
}

// occupancy displacement of a cycle along a direction (for magnetism tests).
export function dot(a: Point, b: Point): number {
  return a[0] * b[0] + a[1] * b[1];
}
