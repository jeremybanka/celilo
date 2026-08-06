// DOM harness for widget smoke tests: happy-dom gives elements/document, but it
// has no real canvas 2D context and we want deterministic control over the
// animation loop. So we patch in a fake 2D context (records draw calls) and a
// flushable requestAnimationFrame, plus matchMedia / IntersectionObserver / etc.
//
// This is a SMOKE harness — it proves the pipeline mounts, paints, and tears
// down. It does not assert pixels. Pixel-correct headless rendering is ISS-0124.

import { GlobalRegistrator } from '@happy-dom/global-registrator';

let frames: Map<number, FrameRequestCallback> = new Map();
let nextId = 1;
let scheduledCount = 0;
let drawCalls = 0;
const filledText: string[] = [];
type FillTextCall = { text: string; x: number; y: number; align: string; font: string };
const fillTextArgs: FillTextCall[] = [];
let measureTextWidth: ((text: string, font: string) => number) | undefined;
let mediaMatches = false;

function fakeContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const noop = (): void => {};
  const draw = (): void => {
    drawCalls++;
  };
  const ctx = {
    canvas,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: '',
    lineJoin: '',
    shadowColor: '',
    shadowBlur: 0,
    globalAlpha: 1,
    font: '',
    textAlign: '',
    textBaseline: '',
    beginPath: noop,
    closePath: noop,
    save: noop,
    restore: noop,
    arc: draw,
    fill: draw,
    stroke: draw,
    moveTo: noop,
    lineTo: noop,
    rect: noop,
    fillRect: draw,
    strokeRect: draw,
    clearRect: noop,
    fillText: (t: string, x?: number, y?: number) => {
      filledText.push(String(t));
      fillTextArgs.push({
        text: String(t),
        x: Number(x),
        y: Number(y),
        align: String(ctx.textAlign),
        font: String(ctx.font),
      });
      return draw();
    },
    strokeText: draw,
    putImageData: draw,
    measureText: (t: string) =>
      ({ width: measureTextWidth ? measureTextWidth(t, String(ctx.font)) : 10 }) as TextMetrics,
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
      width: w,
      height: h,
    }),
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
      width: w,
      height: h,
    }),
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

export function installDom(
  opts: { reducedMotion?: boolean; measureTextWidth?: (text: string, font: string) => number } = {},
): void {
  GlobalRegistrator.register();
  frames = new Map();
  nextId = 1;
  scheduledCount = 0;
  drawCalls = 0;
  filledText.length = 0;
  fillTextArgs.length = 0;
  measureTextWidth = opts.measureTextWidth;
  mediaMatches = opts.reducedMotion ?? false;

  // biome-ignore lint/suspicious/noExplicitAny: patching test globals
  const g = globalThis as any;

  g.HTMLCanvasElement.prototype.getContext = function getContext(this: HTMLCanvasElement) {
    return fakeContext(this);
  };
  g.requestAnimationFrame = (cb: FrameRequestCallback): number => {
    const id = nextId++;
    frames.set(id, cb);
    scheduledCount++;
    return id;
  };
  g.cancelAnimationFrame = (id: number): void => {
    frames.delete(id);
  };
  g.matchMedia = (query: string) => ({
    matches: mediaMatches,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  g.IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  if (typeof g.ImageData !== 'function') {
    g.ImageData = class {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    };
  }
  g.devicePixelRatio = 1;
  // no Font Loading API -> ensureFontLoaded early-returns (deterministic, no hang)
  try {
    Object.defineProperty(document, 'fonts', { value: undefined, configurable: true });
  } catch {
    g.document.fonts = undefined;
  }
}

export function uninstallDom(): void {
  GlobalRegistrator.unregister();
}

// Run pending animation frames (paint drains; the pulse loop reschedules, so it
// runs up to `max` frames). Returns how many frames actually fired.
export function flushFrames(max = 4000): number {
  let n = 0;
  while (frames.size && n < max) {
    const next = frames.entries().next().value as [number, FrameRequestCallback];
    frames.delete(next[0]);
    next[1](performance.now());
    n++;
  }
  return n;
}

export const pendingFrames = (): number => frames.size;
export const rafScheduled = (): number => scheduledCount;
export const drawCallCount = (): number => drawCalls;
/** every string handed to fillText since installDom() — lets a test assert what was stamped */
export const filledTexts = (): string[] => [...filledText];
/** full fillText calls (position, textAlign, font at call time) — for placement tests */
export const fillTextCalls = (): FillTextCall[] => [...fillTextArgs];
export const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
