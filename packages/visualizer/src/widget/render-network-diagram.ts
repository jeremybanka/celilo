// renderNetworkDiagram: an embeddable, deterministic architecture diagram in the
// celilo silicon-trace motif. Sibling of renderCeliloMark. Thin orchestrator
// (Rule 10.5): generateDiagram (../gen/diagram) → draw chips into the base →
// animate the edges routing in (./animator) → draw silkscreen labels + the hub
// emphasis ring. One-shot paint (no idle loop). Canvas text isn't readable by
// assistive tech, so the container is role="img" with a descriptive aria-label
// listing the components + connections.

import { type ImageLike, makeImage } from '../core/image';
import { type DiagramSpec, generateDiagram } from '../gen/diagram';
import { DARK_PALETTE, type Palette, type RGB } from '../core/types';
import { drawComponent } from '../render/raster';
import { Animator } from './animator';
import { ensureFontLoaded } from './text-mask';

export interface NetworkDiagramOptions {
  width: number;
  height: number;
  palette: Palette;
  paintSpeed: number; // events/frame during the routing animation
  labelFont: string;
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

  // --- layered canvases (trace = persistent paint; head = animation overlay) ---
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
  // narrowed non-null capture, so nested closures keep the type
  const ctx = traceCtx;
  const animator = new Animator(traceCtx, headCtx);

  // --- accessibility: canvas text isn't readable by AT, so describe the graph ---
  container.setAttribute('role', 'img');
  applyAria(container, spec);

  let generation = 0;
  let destroyed = false;
  let started = false;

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

  // draw the silkscreen labels + hub emphasis ring onto the (finished) trace layer.
  function drawLabelsAndEmphasis(nodes: ReturnType<typeof generateDiagram>['nodes']): void {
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
      // fit the label to the chip width (shrink font until it fits ~84% of body).
      let size = Math.min(Math.round(bh * 0.4), 22);
      ctx.font = `${size}px "${opts.labelFont}", ui-monospace, monospace`;
      while (size > 8 && ctx.measureText(n.label).width > bw * 0.84) {
        size--;
        ctx.font = `${size}px "${opts.labelFont}", ui-monospace, monospace`;
      }
      ctx.fillStyle = rgb(n.emphasis ? opts.palette.pad : opts.palette.trace);
      ctx.fillText(n.label, (x0 + x1) / 2, (y0 + y1) / 2);
    }
  }

  function paint(): void {
    const myGen = ++generation;
    const { W, H } = sizeCanvases();
    const result = generateDiagram(W, H, spec, { clearance: opts.clearance, step: opts.step });

    // base = board colour + all chips (drawn instantly); edges animate in on top.
    const base: ImageLike = makeImage(W, H, opts.palette.board);
    for (const c of result.components) drawComponent(base, c.body, c.pins, opts.palette);

    const reduce = opts.respectReducedMotion && prefersReducedMotion();
    animator.play(base, result.events, {
      palette: opts.palette,
      speed: reduce ? Math.max(1, result.events.length) : opts.paintSpeed,
      showJunctions: true,
      onDone: () => {
        if (destroyed || myGen !== generation) return;
        drawLabelsAndEmphasis(result.nodes);
      },
    });
  }

  function start(): void {
    if (started || destroyed) return;
    started = true;
    void ensureFontLoaded(opts.labelFont, 400).then(() => {
      if (!destroyed) paint();
    });
  }

  // paint when scrolled into view (the diagram is a below-the-fold slide); fall
  // back to immediate paint if no IntersectionObserver or startWhenVisible off.
  let observer: IntersectionObserver | null = null;
  if (opts.startWhenVisible && typeof IntersectionObserver === 'function') {
    observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer?.disconnect();
        observer = null;
        start();
      }
    });
    observer.observe(wrap);
  } else {
    start();
  }

  return {
    stop() {
      animator.stop();
    },
    destroy() {
      destroyed = true;
      generation++;
      animator.stop();
      observer?.disconnect();
      wrap.remove();
    },
    setOptions(partial: Partial<NetworkDiagramOptions>) {
      if (destroyed) return;
      opts = { ...opts, ...partial };
      started = false;
      start();
    },
  };
}

// Build an aria-label + sr-only edge list from the spec.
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
