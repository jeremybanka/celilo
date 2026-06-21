// renderIconBoard: a random routed board whose chips are clickable software
// logos. The generator (../gen/icon-board) places uniform chips + autoroutes
// random circuitry; the traces animate on the canvas, and a DOM overlay places
// an <a> (logo inside) over each chip body so they're real, accessible links.

import { type ImageLike, makeImage } from '../core/image';
import { generateIconBoard } from '../gen/icon-board';
import { DARK_PALETTE, type Palette } from '../core/types';
import { drawComponent } from '../render/raster';
import { Animator } from './animator';
import type { FlickerOptions, PulseOptions } from './preset';

export interface IconBoardItem {
  name: string;
  url: string;
  icon: string; // simple-icons 24x24 path
}

export interface IconBoardWidgetOptions {
  width: number;
  height: number;
  palette: Palette;
  paintSpeed: number;
  chipSize: number; // logical px (scaled by dpr internally)
  seed: number;
  pulse: PulseOptions | false;
  /** neon-flicker over the traces, or false */
  flicker: FlickerOptions | false;
  /** keep chips + routing this far (logical px) from every edge */
  inset: number;
  /** class applied to each chip <a> so the host page can style it */
  chipClass: string;
  respectReducedMotion: boolean;
  startWhenVisible: boolean;
}

export const ICON_BOARD_DEFAULTS: IconBoardWidgetOptions = {
  width: 1280,
  height: 600,
  palette: DARK_PALETTE,
  paintSpeed: 3,
  chipSize: 60,
  seed: 7,
  pulse: false,
  flicker: false,
  inset: 0,
  chipClass: 'celilo-icon-chip',
  respectReducedMotion: true,
  startWhenVisible: true,
};

export interface IconBoardHandle {
  stop(): void;
  destroy(): void;
  setOptions(partial: Partial<IconBoardWidgetOptions>): void;
}

const prefersReducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function renderIconBoard(
  container: HTMLElement,
  items: IconBoardItem[],
  options: Partial<IconBoardWidgetOptions> = {},
): IconBoardHandle {
  if (container instanceof HTMLCanvasElement) {
    throw new Error('renderIconBoard: pass a container element, not a <canvas>.');
  }
  let opts: IconBoardWidgetOptions = { ...ICON_BOARD_DEFAULTS, ...options };

  const wrap = document.createElement('div');
  wrap.style.position = 'relative';
  wrap.style.lineHeight = '0';
  const traceCanvas = document.createElement('canvas');
  const headCanvas = document.createElement('canvas');
  for (const c of [headCanvas]) {
    c.style.position = 'absolute';
    c.style.left = '0';
    c.style.top = '0';
    c.style.pointerEvents = 'none';
  }
  // overlay layer holds the clickable logo chips above both canvases
  const overlay = document.createElement('div');
  overlay.style.position = 'absolute';
  overlay.style.inset = '0';
  overlay.style.pointerEvents = 'none'; // only the chips themselves are clickable
  wrap.append(traceCanvas, headCanvas, overlay);
  container.append(wrap);

  const traceCtx = traceCanvas.getContext('2d', { willReadFrequently: true });
  const headCtx = headCanvas.getContext('2d');
  if (!traceCtx || !headCtx) throw new Error('renderIconBoard: 2D canvas context unavailable');
  const animator = new Animator(traceCtx, headCtx);

  let generation = 0;
  let destroyed = false;
  let started = false;
  let painted = false;
  let pulsing = false;
  let onscreen = false;
  let visible = typeof document === 'undefined' || !document.hidden;
  let lastBase: ImageLike | null = null;
  let lastTraces: { pts: [number, number][]; w: number }[] = [];

  function dprValue(): number {
    return Math.max(1, Math.min(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1, 3));
  }
  function sizeCanvases(): { W: number; H: number; dpr: number } {
    const dpr = dprValue();
    const W = Math.round(opts.width * dpr);
    const H = Math.round(opts.height * dpr);
    for (const c of [traceCanvas, headCanvas]) {
      c.width = W;
      c.height = H;
      c.style.width = `${opts.width}px`;
      c.style.height = `${opts.height}px`;
    }
    return { W, H, dpr };
  }

  function buildOverlay(
    chips: { index: number; body: [number, number, number, number] }[],
    dpr: number,
  ): void {
    overlay.replaceChildren();
    for (const chip of chips) {
      const item = items[chip.index];
      if (!item) continue;
      const [x0, y0, x1, y1] = chip.body;
      const a = document.createElement('a');
      a.className = opts.chipClass;
      a.href = item.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = item.name;
      a.setAttribute('aria-label', `${item.name} — project page`);
      a.style.position = 'absolute';
      a.style.left = `${x0 / dpr}px`;
      a.style.top = `${y0 / dpr}px`;
      a.style.width = `${(x1 - x0) / dpr}px`;
      a.style.height = `${(y1 - y0) / dpr}px`;
      a.style.pointerEvents = 'auto';
      // colour is left to the host page's `${opts.chipClass}` CSS so it follows
      // the theme + supports :hover; the svg inherits via currentColor.
      a.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="width:60%;height:60%"><path d="${item.icon}"/></svg>`;
      overlay.append(a);
    }
  }

  // steady-state loop drives pulses AND/OR neon flicker over the traces.
  function startAlive(): void {
    if (pulsing || !painted || !lastBase) return;
    const p = opts.pulse;
    const f = opts.flicker;
    if (!p && !f) return;
    pulsing = true;
    animator.pulse(lastBase, lastTraces, {
      palette: opts.palette,
      speed: () => (p ? p.speed : 0),
      intensity: () => (p ? p.intensity : 0),
      density: () => (p ? p.density : 0),
      color: () => (p ? p.color : '#ffffff'),
      flicker: () => (f ? f.amount : 0),
      flickerSpeed: () => (f ? f.speed : 1),
    });
  }
  function stopAlive(): void {
    if (!pulsing) return;
    animator.stop();
    pulsing = false;
  }
  function reconcile(): void {
    if (!painted) return;
    if ((opts.pulse || opts.flicker) && visible && onscreen) startAlive();
    else stopAlive();
  }

  function paint(animate: boolean): void {
    const myGen = ++generation;
    stopAlive();
    painted = false;
    const { W, H, dpr } = sizeCanvases();
    const result = generateIconBoard(W, H, items.length, {
      chipSize: Math.round(opts.chipSize * dpr),
      seed: opts.seed,
      inset: Math.round(opts.inset * dpr),
    });
    const base: ImageLike = makeImage(W, H, opts.palette.board);
    // draw each chip's body outline + all its pad sites (used + unused) so the
    // chips read as ICs with connection points around the edges; the logo is a
    // DOM overlay centered on top.
    for (const chip of result.chips) drawComponent(base, chip.body, chip.pins, opts.palette);
    lastBase = base;
    lastTraces = result.traces.map((t) => ({ pts: t.pts as [number, number][], w: t.w }));
    buildOverlay(result.chips, dpr);

    const instant = !animate || (opts.respectReducedMotion && prefersReducedMotion());
    animator.play(base, result.events, {
      palette: opts.palette,
      speed: instant ? Math.max(1, result.events.length) : opts.paintSpeed,
      showJunctions: true,
      onDone: () => {
        if (destroyed || myGen !== generation) return;
        painted = true;
        reconcile();
      },
    });
  }

  function start(): void {
    if (started || destroyed) return;
    started = true;
    paint(true);
  }

  const onVisibility = (): void => {
    visible = !document.hidden;
    reconcile();
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);

  let observer: IntersectionObserver | null = null;
  if (opts.startWhenVisible && typeof IntersectionObserver === 'function') {
    observer = new IntersectionObserver((entries) => {
      onscreen = entries.some((e) => e.isIntersecting);
      if (onscreen && !started) start();
      reconcile();
    });
    observer.observe(wrap);
  } else {
    onscreen = true;
    start();
  }

  return {
    stop() {
      stopAlive();
    },
    destroy() {
      destroyed = true;
      generation++;
      stopAlive();
      animator.stop();
      observer?.disconnect();
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', onVisibility);
      wrap.remove();
    },
    setOptions(partial: Partial<IconBoardWidgetOptions>) {
      if (destroyed) return;
      opts = { ...opts, ...partial };
      if (started) paint(false);
    },
  };
}
