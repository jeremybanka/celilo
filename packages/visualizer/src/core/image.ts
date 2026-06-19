// Image + masks. Operates on a plain {data,width,height} RGBA buffer (the same
// shape as the browser's ImageData) so it is fully testable headless in Vitest.

import { DEFAULT_PALETTE, type Mask, type Palette, type RGB } from './types';

export interface ImageLike {
  data: Uint8ClampedArray; // RGBA, row-major, length width*height*4
  width: number;
  height: number;
}

export function makeImage(width: number, height: number, fill?: RGB): ImageLike {
  const data = new Uint8ClampedArray(width * height * 4);
  if (fill) {
    for (let i = 0; i < width * height; i++) {
      data[i * 4] = fill[0];
      data[i * 4 + 1] = fill[1];
      data[i * 4 + 2] = fill[2];
      data[i * 4 + 3] = 255;
    }
  } else {
    for (let i = 0; i < width * height; i++) data[i * 4 + 3] = 255;
  }
  return { data, width, height };
}

export function cloneImage(img: ImageLike): ImageLike {
  return {
    data: new Uint8ClampedArray(img.data),
    width: img.width,
    height: img.height,
  };
}

export function getPixel(img: ImageLike, x: number, y: number): RGB {
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
}

export function setPixel(img: ImageLike, x: number, y: number, c: RGB): void {
  const i = (y * img.width + x) * 4;
  img.data[i] = c[0];
  img.data[i + 1] = c[1];
  img.data[i + 2] = c[2];
  img.data[i + 3] = 255;
}

// --- masks (mirror python Board.core/halo + the bright-pad test) ---

// Bright trace core: green AND blue both >= coreMin.
export function coreMask(img: ImageLike, palette: Palette = DEFAULT_PALETTE): Mask {
  const { data, width, height } = img;
  const m = new Uint8Array(width * height);
  const t = palette.coreMin;
  for (let i = 0; i < width * height; i++) {
    if (data[i * 4 + 1] >= t && data[i * 4 + 2] >= t) m[i] = 1;
  }
  return m;
}

// Mid-bright halo band (used for smear detection): SMEAR_LO <= g < coreMin.
const SMEAR_LO = 70;
export function haloMask(img: ImageLike, palette: Palette = DEFAULT_PALETTE): Mask {
  const { data, width, height } = img;
  const m = new Uint8Array(width * height);
  const t = palette.coreMin;
  for (let i = 0; i < width * height; i++) {
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    if (g >= SMEAR_LO && g < t && b >= SMEAR_LO) m[i] = 1;
  }
  return m;
}

// Very-bright pad/ring pixels: green AND blue both >= brightMin.
export function padMask(img: ImageLike, palette: Palette = DEFAULT_PALETTE): Mask {
  const { data, width, height } = img;
  const m = new Uint8Array(width * height);
  const t = palette.brightMin;
  for (let i = 0; i < width * height; i++) {
    if (data[i * 4 + 1] >= t && data[i * 4 + 2] >= t) m[i] = 1;
  }
  return m;
}
