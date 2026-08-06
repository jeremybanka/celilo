// Animator: replays an event timeline onto two stacked canvases — `traceCtx`
// accumulates the copper/water laid (persistent), `headCtx` is cleared each frame
// to draw the glowing heads on top. Each path is a "lane" with an independent
// cursor, a random speed, and a staggered start, so paths travel at different
// speeds and enter over time. Speed is purely visual.
//
// play(): finite — a fixed event list, finishes when all lanes drain.
// playLive(): infinite — a pump() supplies new lanes each frame; runs until stop().

import type { ImageLike } from '../core/image';
import { DEFAULT_PALETTE, type Palette, type Point, traceShade } from '../core/types';
import type { SimEvent } from '../sim/lightcycle';

const rgb = (c: [number, number, number]) => `rgb(${c[0]},${c[1]},${c[2]})`;

/**
 * The pulse glow, as concentric rings of [radius multiplier, alpha multiplier]
 * rather than a canvas shadow. Outer ring is the halo, last ring is the bright
 * core. Each ring is filled as ONE batched path, so the whole steady-state loop
 * costs a couple of fills a frame instead of a blur pass per pulse.
 */
const GLOW_RINGS: ReadonlyArray<readonly [number, number]> = [
  // A ring has a hard outer edge where a shadow tapered off smoothly. These
  // numbers are the ones confirmed by eye on a real page; a wider, fainter halo
  // hides that edge better in theory but was not what got signed off, and fill
  // area grows with the square of the radius. More rings would taper better
  // still, but cost a fill each — which is the whole thing we are buying back.
  [2.6, 0.42],
  [1, 1],
];

export interface PlayOptions {
  speed: number; // base paint rate (events/frame) before each path's speed factor
  /**
   * Size+glow of the via/pad node drawn where each path terminates, 0..1.
   * 1 = the full PCB via; 0 = none. Every path ends in one, so wherever many
   * paths stop in the same place (a stalled corner of a letter, the outflow
   * edge) the pads stack into a bright blob — turn this down to calm that.
   */
  junctionScale: number;
  palette?: Palette;
  onProgress?: (done: number, total: number) => void;
  onDone?: () => void;
}

interface Lane {
  events: SimEvent[];
  cursor: number;
  start: number;
  speed: number;
  accum: number;
  head: { x: number; y: number; dir: Point; w: number } | null;
}

export class Animator {
  private raf = 0;
  constructor(
    private readonly traceCtx: CanvasRenderingContext2D,
    private readonly headCtx: CanvasRenderingContext2D,
  ) {}

  stop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.headCtx.clearRect(0, 0, this.headCtx.canvas.width, this.headCtx.canvas.height);
  }

  reset(base: ImageLike): void {
    this.stop();
    const id = new ImageData(new Uint8ClampedArray(base.data), base.width, base.height);
    this.traceCtx.putImageData(id, 0, 0);
    this.headCtx.clearRect(0, 0, base.width, base.height);
  }

  // shared drawing + lane stepping for both finite and live playback.
  private setup(base: ImageLike, opts: PlayOptions) {
    const palette = opts.palette ?? DEFAULT_PALETTE;
    const traceCol = rgb(palette.trace);
    const padCol = rgb(palette.pad);
    const boardCol = rgb(palette.board);
    const tctx = this.traceCtx;
    const hctx = this.headCtx;
    tctx.lineCap = 'round';
    tctx.lineJoin = 'round';

    const disc = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number, col: string) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
    };
    const ring = (
      ctx: CanvasRenderingContext2D,
      x: number,
      y: number,
      r: number,
      col: string,
      lw = 1.5,
    ) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.strokeStyle = col;
      ctx.lineWidth = lw;
      ctx.stroke();
    };
    const node = (x: number, y: number, w: number, impact: boolean) => {
      const s = opts.junctionScale;
      tctx.shadowColor = padCol;
      tctx.shadowBlur = 12 * s;
      ring(tctx, x, y, (w + (impact ? 5 : 3)) * s, traceCol, 1.5);
      disc(tctx, x, y, (w + 2) * s, padCol);
      tctx.shadowBlur = 0;
      disc(tctx, x, y, Math.max(1, w - 1) * s, boardCol); // dark centre (via look)
    };
    const apply = (e: SimEvent, lane: Lane): void => {
      switch (e.kind) {
        case 'spawn':
          lane.head = { x: e.at[0], y: e.at[1], dir: e.dir, w: e.w };
          break;
        case 'move': {
          const col = rgb(traceShade(e.w, palette));
          tctx.shadowColor = col;
          tctx.shadowBlur = 3 + e.w * 2;
          tctx.strokeStyle = col;
          tctx.lineWidth = e.w * 2;
          tctx.beginPath();
          tctx.moveTo(e.from[0], e.from[1]);
          tctx.lineTo(e.to[0], e.to[1]);
          tctx.stroke();
          tctx.shadowBlur = 0;
          lane.head = { x: e.to[0], y: e.to[1], dir: e.dir, w: e.w };
          break;
        }
        case 'junction':
          if (opts.junctionScale > 0) node(e.at[0], e.at[1], e.w, false);
          lane.head = null;
          break;
        case 'impact':
          if (opts.junctionScale > 0) node(e.at[0], e.at[1], e.w, true);
          lane.head = null;
          break;
      }
    };
    const stepLane = (lane: Lane, frameNo: number): void => {
      if (frameNo < lane.start || lane.cursor >= lane.events.length) return;
      lane.accum += opts.speed * lane.speed;
      let budget = Math.floor(lane.accum);
      lane.accum -= budget;
      while (budget-- > 0 && lane.cursor < lane.events.length)
        apply(lane.events[lane.cursor++], lane);
    };
    const drawHeads = (lanes: Lane[]): void => {
      hctx.clearRect(0, 0, base.width, base.height);
      hctx.shadowColor = padCol;
      hctx.shadowBlur = 14;
      for (const lane of lanes) {
        const h = lane.head;
        if (!h) continue;
        disc(hctx, h.x, h.y, h.w + 1, padCol);
        disc(
          hctx,
          h.x + h.dir[0] * (h.w + 2),
          h.y + h.dir[1] * (h.w + 2),
          Math.max(1, h.w - 1),
          '#ffffff',
        );
      }
      hctx.shadowBlur = 0;
    };
    const clearHeads = () => hctx.clearRect(0, 0, base.width, base.height);
    return { stepLane, drawHeads, clearHeads };
  }

  private makeLane(events: SimEvent[], start: number): Lane {
    const id = events[0]?.cycle ?? 0;
    const speed = 0.45 + ((((Math.sin(id * 12.9898) * 43758.5453) % 1) + 1) % 1) * 1.9; // ~0.45..2.35
    return { events, cursor: 0, start, speed, accum: 0, head: null };
  }

  play(base: ImageLike, events: SimEvent[], opts: PlayOptions): void {
    this.reset(base);
    const { stepLane, drawHeads, clearHeads } = this.setup(base, opts);
    const byCycle = new Map<number, SimEvent[]>();
    for (const e of events) {
      const arr = byCycle.get(e.cycle);
      if (arr) arr.push(e);
      else byCycle.set(e.cycle, [e]);
    }
    const ordered = [...byCycle.entries()].sort(
      ([aId, aEvents], [bId, bEvents]) => aEvents[0].t - bEvents[0].t || aId - bId,
    );
    const stagger = Math.max(1, Math.floor(120 / Math.max(1, ordered.length)));
    const lanes = ordered.map(([, cycleEvents], i) => this.makeLane(cycleEvents, i * stagger));
    const total = events.length;
    let frameNo = 0;
    const frame = (): void => {
      frameNo++;
      for (const lane of lanes) stepLane(lane, frameNo);
      drawHeads(lanes);
      let done = 0;
      for (const l of lanes) done += l.cursor;
      opts.onProgress?.(done, total);
      if (lanes.some((l) => l.cursor < l.events.length)) {
        this.raf = requestAnimationFrame(frame);
      } else {
        clearHeads();
        this.raf = 0;
        opts.onDone?.();
      }
    };
    this.raf = requestAnimationFrame(frame);
  }

  // Steady-state "alive" loop: ride bright pulses along the finished trace
  // polylines (on the overlay, so the painted copper underneath stays put),
  // travelling in path order (the flow direction) and looping — like current
  // flowing through the circuit. Runs until stop()/reset()/a new play().
  // speed (px/frame) and intensity (0..1) are read live each frame, so dragging
  // their knobs reshapes a running pulse in real time.
  pulse(
    base: ImageLike,
    polys: Array<{ pts: Point[]; w: number }>,
    opts: {
      palette?: Palette;
      speed?: () => number;
      intensity?: () => number;
      density?: () => number;
      color?: () => string;
      laneFraction?: () => number;
      flicker?: () => number;
      flickerSpeed?: () => number;
    } = {},
  ): void {
    this.stop();
    const palette = opts.palette ?? DEFAULT_PALETTE;
    const boardCol = rgb(palette.board);
    const getSpeed = opts.speed ?? (() => 1.3);
    const getInten = opts.intensity ?? (() => 0.6);
    const getDensity = opts.density ?? (() => 0.55);
    const getColor = opts.color ?? (() => '#ffffff');
    const getLaneFraction = opts.laneFraction ?? (() => 1);
    const getFlicker = opts.flicker ?? (() => 0);
    const getFlickerSpeed = opts.flickerSpeed ?? (() => 1);
    const hctx = this.headCtx;

    // precompute per-path cumulative arc length + a phase offset. Pulse COUNT is
    // computed live from the density knob (a target spacing).
    const lanes = polys
      .filter((p) => p.pts.length >= 2)
      .map((p, idx) => {
        const cum = [0];
        for (let i = 0; i < p.pts.length - 1; i++)
          cum.push(
            cum[i] + Math.hypot(p.pts[i + 1][0] - p.pts[i][0], p.pts[i + 1][1] - p.pts[i][1]),
          );
        const len = cum[cum.length - 1];
        return {
          pts: p.pts,
          cum,
          len,
          w: p.w,
          phase: ((((Math.sin(idx * 12.9898) * 43758.5453) % 1) + 1) % 1) * Math.max(1, len),
        };
      })
      .filter((l) => l.len > 8);

    // Binary search rather than a linear walk. A smooth stream steps pixel by
    // pixel, so `cum` runs to hundreds of entries, and scanning it for every
    // pulse on every frame was O(lanes x pulses x points) of main-thread JS.
    const pointAt = (lane: (typeof lanes)[number], s: number): [number, number] => {
      const cum = lane.cum;
      let lo = 1;
      let hi = cum.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] < s) lo = mid + 1;
        else hi = mid;
      }
      const i = lo;
      const i0 = i - 1;
      const segLen = lane.cum[i] - lane.cum[i0] || 1;
      const f = (s - lane.cum[i0]) / segLen;
      const a = lane.pts[i0];
      const b = lane.pts[i];
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    };

    // a trace's momentary DIM (0 = lit, 1 = off). Mostly 0, with sparse fluttering
    // dropouts so only a few "tubes" flicker at once — cheap, and true to a flaky
    // neon sign. `amt` widens how many tubes drop out.
    const dropout = (phase: number, ft: number, amt: number): number => {
      const f = Math.sin(ft * 0.05 + phase * 2.1);
      const thresh = 0.94 - 0.16 * amt;
      if (f < thresh) return 0;
      const d = (f - thresh) / (1 - thresh); // ramp into the dropout
      const flutter = 0.5 + 0.5 * Math.sin(ft * 0.9 + phase * 9); // fast buzz within it
      return Math.min(1, d * (0.35 + 0.65 * flutter));
    };

    // Flat [x, y, r, ...] scratch for the frame's pulses, reused so the loop
    // allocates nothing once it has grown to size.
    const pulseBuf: number[] = [];

    let t = 0;
    let ft = 0;
    let last = 0;
    const frame = (ts: number): void => {
      // advance by real elapsed time (in 60fps-frame units) so speeds are
      // frame-rate independent — otherwise toggling pulse changes the fps and the
      // flicker appears to speed up/slow down. Clamp to avoid jumps after a stall.
      const dt = last ? Math.min(3, (ts - last) / 16.667) : 1;
      last = ts;
      t += getSpeed() * dt;
      ft += getFlickerSpeed() * dt;
      hctx.clearRect(0, 0, base.width, base.height);

      // neon flicker: leave the painted traces alone and only DIM the few tubes
      // currently dropping out — board-colour drawn over their path on the overlay
      // (so it composites down to "off"). No trace-canvas re-render, nodes untouched.
      const fAmt = Math.max(0, Math.min(1, getFlicker()));
      if (fAmt > 0.01) {
        hctx.lineCap = 'round';
        hctx.lineJoin = 'round';
        const breathe = (0.5 + 0.5 * Math.sin(ft * 0.02)) * 0.06 * fAmt; // subtle whole-board breath
        if (breathe > 0.002) {
          hctx.globalAlpha = breathe;
          hctx.fillStyle = boardCol;
          hctx.fillRect(0, 0, base.width, base.height);
        }
        hctx.strokeStyle = boardCol;
        for (const lane of lanes) {
          const d = dropout(lane.phase, ft, fAmt);
          if (d <= 0.02) continue;
          hctx.globalAlpha = Math.min(1, d);
          hctx.lineWidth = lane.w * 2 + 3;
          hctx.beginPath();
          hctx.moveTo(lane.pts[0][0], lane.pts[0][1]);
          for (let i = 1; i < lane.pts.length; i++) hctx.lineTo(lane.pts[i][0], lane.pts[i][1]);
          hctx.stroke();
        }
        hctx.globalAlpha = 1;
      }

      const inten = Math.max(0, Math.min(1, getInten()));
      if (inten > 0.004) {
        // glow controls brightness (alpha + size + halo); colour is the chosen hue.
        const col = getColor();
        const spacingPx = 400 - 360 * Math.max(0, Math.min(1, getDensity())); // dense knob => closer pulses

        // Collect this frame's pulses first, then paint them as a few batched
        // layers. The glow used to be a per-pulse shadowBlur, which is one blur
        // pass PER DOT — on a viewport-wide mark that is ~850 blurs a frame, and
        // it was the single most expensive thing in this loop. Concentric
        // alpha-stepped rings approximate the same falloff for a plain fill.
        // Batching into one path per ring is what keeps it cheap; note that a
        // shadow on a batched path is NOT the answer, since the shadow's
        // bounding box then spans the whole canvas and costs more, not less.
        let n = 0;
        const laneFrac = Math.max(0, Math.min(1, getLaneFraction()));
        for (const lane of lanes) {
          // per-lane stable pseudo-random gate: phase/len is uniform-ish 0..1,
          // so laneFraction 0.01 keeps ~1% of lanes pulsing, the rest dark
          if (laneFrac < 1 && lane.phase / Math.max(1, lane.len) > laneFrac) continue;
          const nPulse = Math.max(1, Math.round(lane.len / spacingPx));
          const spacing = lane.len / nPulse;
          const r = Math.max(0.8, lane.w * (0.55 + 0.9 * inten));
          for (let k = 0; k < nPulse; k++) {
            const s = (((lane.phase + t + k * spacing) % lane.len) + lane.len) % lane.len;
            const [x, y] = pointAt(lane, s);
            pulseBuf[n++] = x;
            pulseBuf[n++] = y;
            pulseBuf[n++] = r;
          }
        }

        hctx.shadowColor = 'transparent';
        hctx.shadowBlur = 0;
        hctx.fillStyle = col;
        for (let g = 0; g < GLOW_RINGS.length; g++) {
          const [mult, alpha] = GLOW_RINGS[g];
          hctx.globalAlpha = Math.min(1, alpha * inten);
          hctx.beginPath();
          for (let i = 0; i < n; i += 3) {
            const x = pulseBuf[i];
            const y = pulseBuf[i + 1];
            const r = pulseBuf[i + 2] * mult;
            hctx.moveTo(x + r, y); // start a fresh subpath, or arcs chain together
            hctx.arc(x, y, r, 0, Math.PI * 2);
          }
          hctx.fill();
        }
        hctx.globalAlpha = 1;
      }
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }

  // Infinite playback: `pump` is called each frame and returns zero or more new
  // paths (each a SimEvent[]) to append as lanes. Runs until stop().
  playLive(base: ImageLike, opts: PlayOptions, pump: () => SimEvent[][]): void {
    this.reset(base);
    const { stepLane, drawHeads } = this.setup(base, opts);
    let lanes: Lane[] = [];
    let frameNo = 0;
    let produced = 0;
    const frame = (): void => {
      frameNo++;
      for (const ev of pump()) {
        if (ev.length) {
          lanes.push(this.makeLane(ev, frameNo));
          produced++;
        }
      }
      for (const lane of lanes) stepLane(lane, frameNo);
      drawHeads(lanes);
      // drop fully-painted lanes (their copper persists) to bound per-frame work
      lanes = lanes.filter((l) => l.cursor < l.events.length || l.head !== null);
      opts.onProgress?.(produced, produced);
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }
}
