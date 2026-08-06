// text-mask: rasterize a word into a boolean obstacle mask via a DOM <canvas>.
// This is the ONE DOM dependency in the generate path (see D3 / ISS-0124 — a
// headless rasterizer will eventually live behind this same shape).

// Ensure the requested font is actually loaded before we measure/raster, so the
// mask isn't built against a fallback face on first paint (D5). No-ops cleanly
// in environments without the Font Loading API.
export async function ensureFontLoaded(font: string, weight: number): Promise<void> {
  const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
  if (!fonts) return;
  try {
    // probe at a representative size; the spec ignores size for load purposes.
    await fonts.load(`${weight} 100px "${font}"`);
    await fonts.ready;
  } catch {
    // a missing/unloadable font is non-fatal — buildTextMask falls back to
    // sans-serif. We simply don't block forever on it.
  }
}

// Render `text` sized to fill a `W`x`H` board, returning a Uint8Array mask
// (1 = glyph pixel, 0 = background). Centered by default; `insetX` left-aligns
// the word at that x instead, and `fitW` overrides the width the word is
// shrunk to fit (defaults to the space that placement leaves available).
export function buildTextMask(
  text: string,
  W: number,
  H: number,
  font: string,
  weight: number,
  insetX?: number,
  fitW?: number,
): Uint8Array {
  const off = document.createElement('canvas');
  off.width = W;
  off.height = H;
  const ctx = off.getContext('2d');
  if (!ctx) throw new Error('buildTextMask: 2D canvas context unavailable');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#fff';
  ctx.textAlign = insetX == null ? 'center' : 'left';
  ctx.textBaseline = 'middle';
  // chosen weight + family (falls back to sans-serif if the font isn't installed).
  const fam = `${weight} ${'$'}px "${font}", sans-serif`;
  const maxW = fitW ?? (insetX == null ? W * 0.92 : (W - insetX) * 0.96);
  let size = Math.floor(H * 0.74);
  ctx.font = fam.replace('$', String(size));
  while (size > 12 && ctx.measureText(text).width > maxW) {
    size -= 6;
    ctx.font = fam.replace('$', String(size));
  }
  ctx.fillText(text, insetX == null ? W / 2 : insetX, H / 2);
  const data = ctx.getImageData(0, 0, W, H).data;
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (data[i * 4] > 128) mask[i] = 1;
  return mask;
}
