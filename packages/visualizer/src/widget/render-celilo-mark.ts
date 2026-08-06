// renderCeliloMark: the embeddable, animated celilo brand mark.
//
// This is the only DOM-aware *entrypoint* of the package. It is a thin
// orchestrator (CLAUDE Rule 10.5): it merges options (policy, ./preset),
// rasterizes the wordmark (./text-mask), grows the flow field (../gen/flow),
// and animates it (./animator) — paint-in, then a steady-state pulse/flicker.
//
// Pipeline: ensureFontLoaded -> buildTextMask -> generateFlow -> play -> pulse.

import { type ImageLike, makeImage } from '../core/image';
import { generateFlow } from '../gen/flow';
import { drawObstacleMask } from '../render/raster';
import { Animator } from './animator';
import {
  type CeliloMarkOverrides,
  type FlickerOptions,
  type PulseOptions,
  type SeedMode,
  applyOverrides,
  mergeOptions,
  resolveSeed,
} from './preset';
import { buildTextMask, ensureFontLoaded } from './text-mask';

export interface CeliloMarkHandle {
  /** the concrete seed this instance resolved to (useful for pinning a look) */
  readonly seed: number;
  /** stop all animation (the painted mark stays on screen) */
  stop(): void;
  /** stop, remove listeners/observers, and tear down the created canvases */
  destroy(): void;
  /** re-render with merged option overrides; preserves the seed unless a new one is given */
  setOptions(partial: CeliloMarkOverrides): void;
}

const prefersReducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function renderCeliloMark(
  container: HTMLElement,
  options: CeliloMarkOverrides = {},
): CeliloMarkHandle {
  if (container instanceof HTMLCanvasElement) {
    throw new Error(
      'renderCeliloMark: pass a container element (e.g. a <div>), not a <canvas> — it builds its own layered canvases inside the container.',
    );
  }

  let opts = mergeOptions(options);
  let resolvedSeed = resolveSeed(opts.seed);

  // --- build the two-layer canvas structure inside the container ---
  // trace layer accumulates the painted copper; head layer is the glow overlay.
  // Responsive: fill the container up to the mark's logical width (set in
  // sizeCanvases), and shrink to fit on anything narrower (e.g. a phone).
  // A fixed inline-block at opts.width px overflowed small viewports.
  const wrap = document.createElement('div');
  wrap.style.position = 'relative';
  wrap.style.display = 'block';
  wrap.style.width = '100%';
  wrap.style.marginInline = 'auto'; // stay centred when the container is wider than the mark
  wrap.style.lineHeight = '0';
  const traceCanvas = document.createElement('canvas');
  const headCanvas = document.createElement('canvas');
  headCanvas.style.position = 'absolute';
  headCanvas.style.left = '0';
  headCanvas.style.top = '0';
  wrap.append(traceCanvas, headCanvas);
  container.append(wrap);

  const traceCtx = traceCanvas.getContext('2d', { willReadFrequently: true });
  const headCtx = headCanvas.getContext('2d');
  if (!traceCtx || !headCtx) throw new Error('renderCeliloMark: 2D canvas context unavailable');
  const animator = new Animator(traceCtx, headCtx);

  // --- run lifecycle state ---
  let generation = 0; // invalidates in-flight async boots on setOptions/destroy
  let destroyed = false;
  let streams: Array<{ pts: [number, number][]; w: number }> = [];
  let renderBase: ImageLike | null = null;
  let aliveIntended = false; // true once the paint has finished and pulse should run
  let pulsing = false;
  let visible = typeof document === 'undefined' || !document.hidden;
  let onscreen = true;

  // size the backing store by devicePixelRatio (capped) for crispness; CSS keeps
  // the logical size. The generator/animator work in backing-store pixels.
  function sizeCanvases(): { W: number; H: number } {
    const dpr = Math.max(
      1,
      Math.min(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1, 3),
    );
    const W = Math.round(opts.width * dpr);
    const H = Math.round(opts.height * dpr);
    // Cap the display size at the logical width; the backing store stays W×H
    // (crisp) while CSS scales the on-screen box down to fit a narrow container.
    wrap.style.maxWidth = `${opts.width}px`;
    traceCanvas.width = W;
    traceCanvas.height = H;
    // In-flow, block: full container width, height derived from the W:H backing
    // store so the aspect ratio is preserved as it scales.
    traceCanvas.style.display = 'block';
    traceCanvas.style.width = '100%';
    traceCanvas.style.height = 'auto';
    headCanvas.width = W;
    headCanvas.height = H;
    // Absolute overlay: fill the wrap (which is sized by the trace canvas above).
    headCanvas.style.width = '100%';
    headCanvas.style.height = '100%';
    return { W, H };
  }

  function startPulse(): void {
    if (!renderBase || pulsing) return;
    const pulse = opts.pulse;
    const flicker = opts.flicker;
    if (!pulse && !flicker) return;
    pulsing = true;
    animator.pulse(renderBase, streams, {
      palette: opts.palette,
      speed: () => (pulse ? (pulse as PulseOptions).speed : 0),
      intensity: () => (pulse ? (pulse as PulseOptions).intensity : 0),
      density: () => (pulse ? (pulse as PulseOptions).density : 0),
      color: () => (pulse ? (pulse as PulseOptions).color : '#ffffff'),
      laneFraction: () => (pulse ? ((pulse as PulseOptions).laneFraction ?? 1) : 1),
      flicker: () => (flicker ? (flicker as FlickerOptions).amount : 0),
      flickerSpeed: () => (flicker ? (flicker as FlickerOptions).speed : 1),
    });
  }

  function stopPulse(): void {
    if (!pulsing) return;
    animator.stop();
    pulsing = false;
  }

  // reconcile the steady-state loop with visibility/onscreen — only governs the
  // alive (pulse) phase; the one-shot paint runs regardless.
  function reconcile(): void {
    if (!aliveIntended) return;
    if (visible && onscreen) startPulse();
    else stopPulse();
  }

  async function run(): Promise<void> {
    const myGen = ++generation;
    aliveIntended = false;
    stopPulse();

    const { W, H } = sizeCanvases();
    await ensureFontLoaded(opts.font, opts.fontWeight);
    if (destroyed || myGen !== generation) return;

    // `??`, not `||`: an explicit empty string means "no wordmark, just the
    // board" — a caller wanting a bare curtain (a narrow decorative strip, say)
    // was silently getting `celilo` stamped across it.
    const mask = buildTextMask(
      opts.text ?? 'celilo',
      W,
      H,
      opts.font || 'sans-serif',
      opts.fontWeight,
      opts.textInsetX,
      opts.textFitWidth,
    );
    const base = makeImage(W, H, opts.palette.board);
    drawObstacleMask(base, mask, W, H, opts.obstacleOpacity, opts.palette);

    const result = generateFlow(W, H, {
      seed: resolvedSeed,
      streams: opts.streams,
      dir: opts.flowDir,
      brightPct: opts.brightPct,
      snap: opts.geometry === '45/90',
      clearance: opts.clearance,
      terminateP: opts.connectAtObstacle,
      pooling: opts.pooling,
      turbulence: opts.turbulence * 0.6,
      leeFill: opts.leeFill,
      obstacleMask: mask,
    });
    if (destroyed || myGen !== generation) return;

    renderBase = base;
    streams = result.streams;

    const reduce = opts.respectReducedMotion && prefersReducedMotion();
    animator.play(base, result.events, {
      palette: opts.palette,
      // reduced motion: collapse the paint-in to effectively one frame, then no pulse.
      speed: reduce ? result.events.length : opts.paintSpeed,
      junctionScale: opts.junctionScale,
      onDone: () => {
        if (destroyed || myGen !== generation) return;
        if (reduce) return; // static mark, no steady-state loop
        aliveIntended = true;
        reconcile();
      },
    });
  }

  // --- visibility + offscreen pause (D6) ---
  const onVisibility = (): void => {
    visible = !document.hidden;
    reconcile();
  };
  let observer: IntersectionObserver | null = null;
  if (opts.pauseWhenOffscreen) {
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', onVisibility);
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver((entries) => {
        onscreen = entries.some((e) => e.isIntersecting);
        reconcile();
      });
      observer.observe(wrap);
    }
  }

  void run();

  return {
    get seed() {
      return resolvedSeed;
    },
    stop() {
      aliveIntended = false;
      stopPulse();
    },
    destroy() {
      destroyed = true;
      generation++;
      stopPulse();
      animator.stop();
      observer?.disconnect();
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', onVisibility);
      wrap.remove();
    },
    setOptions(partial: CeliloMarkOverrides) {
      if (destroyed) return;
      const reseed = partial.seed !== undefined;
      // merge over the CURRENT options (not the preset), so successive setOptions
      // calls accumulate rather than reset to defaults.
      opts = applyOverrides(opts, partial);
      if (reseed) resolvedSeed = resolveSeed(partial.seed as SeedMode);
      void run();
    },
  };
}
