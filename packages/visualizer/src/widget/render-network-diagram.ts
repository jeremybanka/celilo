// renderNetworkDiagram: an embeddable, deterministic architecture diagram in the
// celilo silicon-trace motif. Sibling of renderCeliloMark. Thin orchestrator
// (Rule 10.5): generateDiagram (../gen/diagram) → draw chips into the base →
// animate the edges routing in (./animator) → draw silkscreen labels + the hub
// emphasis ring → (optionally) ride pulses along the traces. Canvas text isn't
// readable by assistive tech, so the container is role="img" with a descriptive
// aria-label listing the components + connections.

import { type ImageLike, makeImage } from '../core/image';
import { type DiagramResult, type DiagramSpec, generateDiagram } from '../gen/diagram';
import { DARK_PALETTE, type Palette, type RGB } from '../core/types';
import { drawComponent, drawGroundFill } from '../render/raster';
import { Animator } from './animator';
import type { FlickerOptions, PulseOptions } from './preset';
import { ensureFontLoaded } from './text-mask';

export interface NetworkDiagramOptions {
  width: number;
  height: number;
  palette: Palette;
  paintSpeed: number; // events/frame during the routing animation
  labelFont: string;
  /** multiplier on the auto-fit label size (1 = default) */
  labelScale: number;
  /** ride pulses along the traces after the paint-in, or false for a static diagram */
  pulse: PulseOptions | false;
  /** neon-flicker: sparsely dim traces like a flaky neon sign, or false */
  flicker: FlickerOptions | false;
  /** draw a PCB-style ground-fill hatch in the empty board area */
  groundFill: boolean;
  respectReducedMotion: boolean;
  startWhenVisible: boolean; // defer the paint until scrolled into view
  clearance: number;
  step: number;
}

export const NETWORK_DIAGRAM_DEFAULTS: NetworkDiagramOptions = {
  width: 1280,
  height: 600,
  palette: DARK_PALETTE,
  paintSpeed: 3,
  labelFont: 'Theia',
  labelScale: 1,
  pulse: false,
  flicker: false,
  groundFill: false,
  respectReducedMotion: true,
  startWhenVisible: true,
  clearance: 5,
  step: 2,
};

export interface NetworkDiagramHandle {
  stop(): void;
  destroy(): void;
  setOptions(partial: Partial<NetworkDiagramOptions>): void;
}

const rgb = (c: RGB): string => `rgb(${c[0]},${c[1]},${c[2]})`;
const prefersReducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function renderNetworkDiagram(
  container: HTMLElement,
  spec: DiagramSpec,
  options: Partial<NetworkDiagramOptions> = {},
): NetworkDiagramHandle {
  if (container instanceof HTMLCanvasElement) {
    throw new Error('renderNetworkDiagram: pass a container element, not a <canvas>.');
  }
  let opts: NetworkDiagramOptions = { ...NETWORK_DIAGRAM_DEFAULTS, ...options };

  // --- layered canvases (trace = persistent paint; head = pulse overlay) ---
  const wrap = document.createElement('div');
  wrap.style.position = 'relative';
  wrap.style.display = 'inline-block';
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
  if (!traceCtx || !headCtx) throw new Error('renderNetworkDiagram: 2D canvas context unavailable');
  const ctx = traceCtx; // narrowed non-null capture for nested closures
  const animator = new Animator(traceCtx, headCtx);

  container.setAttribute('role', 'img');
  applyAria(container, spec);

  // --- lifecycle state ---
  let generation = 0;
  let destroyed = false;
  let started = false;
  let painted = false;
  let pulsing = false;
  let onscreen = false;
  let visible = typeof document === 'undefined' || !document.hidden;
  let lastResult: DiagramResult | null = null;
  let lastBase: ImageLike | null = null;

  function sizeCanvases(): { W: number; H: number } {
    const dpr = Math.max(
      1,
      Math.min(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1, 3),
    );
    const W = Math.round(opts.width * dpr);
    const H = Math.round(opts.height * dpr);
    for (const c of [traceCanvas, headCanvas]) {
      c.width = W;
      c.height = H;
      c.style.width = `${opts.width}px`;
      c.style.height = `${opts.height}px`;
    }
    return { W, H };
  }

  function drawLabelsAndEmphasis(nodes: DiagramResult['nodes']): void {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const n of nodes) {
      const [x0, y0, x1, y1] = n.body;
      const bw = x1 - x0;
      const bh = y1 - y0;
      if (n.emphasis) {
        const m = Math.round(bh * 0.16) + 3;
        ctx.strokeStyle = rgb(opts.palette.pad);
        ctx.lineWidth = 2;
        ctx.strokeRect(x0 - m, y0 - m, bw + 2 * m, bh + 2 * m);
      }
      if (!n.label) continue;
      // font follows chip height (chips are scaled by labelScale via the generator),
      // then shrink to fit ~84% of the chip width.
      let size = Math.round(bh * 0.42);
      ctx.font = `${size}px "${opts.labelFont}", ui-monospace, monospace`;
      while (size > 6 && ctx.measureText(n.label).width > bw * 0.84) {
        size--;
        ctx.font = `${size}px "${opts.labelFont}", ui-monospace, monospace`;
      }
      ctx.fillStyle = rgb(n.emphasis ? opts.palette.pad : opts.palette.trace);
      ctx.fillText(n.label, (x0 + x1) / 2, (y0 + y1) / 2);
    }
  }

  // the steady-state "alive" loop drives pulses AND/OR neon flicker (both ride on
  // the head overlay via Animator.pulse). Runs only when wanted + on-screen.
  function startAlive(): void {
    if (pulsing || !painted || !lastBase || !lastResult) return;
    const p = opts.pulse;
    const f = opts.flicker;
    if (!p && !f) return;
    pulsing = true;
    animator.pulse(lastBase, lastResult.traces, {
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
    animator.stop(); // cancels the rAF loop + clears the head overlay
    pulsing = false;
  }

  // run the alive loop only when pulse/flicker is wanted AND the diagram is visible.
  function reconcile(): void {
    if (!painted) return;
    if ((opts.pulse || opts.flicker) && visible && onscreen) startAlive();
    else stopAlive();
  }

  // animate=false paints instantly (re-renders from setOptions without replaying
  // the routing animation), so control tweaks (label size, pulse) feel snappy.
  function paint(animate: boolean): void {
    const myGen = ++generation;
    stopAlive();
    painted = false;
    const { W, H } = sizeCanvases();
    const result = generateDiagram(W, H, spec, {
      clearance: opts.clearance,
      step: opts.step,
      chipScale: opts.labelScale,
    });
    const base: ImageLike = makeImage(W, H, opts.palette.board);
    // ground-fill hatch goes down first (behind chips + traces).
    if (opts.groundFill) drawGroundFill(base, result.blocked, W, H, opts.palette);
    for (const c of result.components) drawComponent(base, c.body, c.pins, opts.palette);
    lastResult = result;
    lastBase = base;

    const instant = !animate || (opts.respectReducedMotion && prefersReducedMotion());
    animator.play(base, result.events, {
      palette: opts.palette,
      speed: instant ? Math.max(1, result.events.length) : opts.paintSpeed,
      showJunctions: true,
      onDone: () => {
        if (destroyed || myGen !== generation) return;
        drawLabelsAndEmphasis(result.nodes);
        painted = true;
        reconcile();
      },
    });
  }

  function start(): void {
    if (started || destroyed) return;
    started = true;
    void ensureFontLoaded(opts.labelFont, 400).then(() => {
      if (!destroyed) paint(true);
    });
  }

  // --- visibility / on-screen tracking (drives initial paint + pulse pause) ---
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
    setOptions(partial: Partial<NetworkDiagramOptions>) {
      if (destroyed) return;
      opts = { ...opts, ...partial };
      // instant re-render (no routing replay) so control changes feel immediate.
      if (started) paint(false);
    },
  };
}

// Build a descriptive aria-label from the spec (canvas text is invisible to AT).
function applyAria(container: HTMLElement, spec: DiagramSpec): void {
  const labelOf = new Map(spec.nodes.map((n) => [n.id, n.label]));
  const named = spec.nodes.filter((n) => n.label).map((n) => n.label as string);
  const conns = spec.edges
    .map((e) => {
      const a = labelOf.get(e.from);
      const b = labelOf.get(e.to);
      return a && b ? `${a} → ${b}` : null;
    })
    .filter((s): s is string => s !== null);
  container.setAttribute(
    'aria-label',
    `Architecture diagram. Components: ${named.join(', ')}. Connections: ${conns.join('; ')}.`,
  );
}
