// preset: the canonical celilo mark configuration + option normalization.
// Pure policy — no DOM, no side effects (resolveSeed's 'time'/'random' modes
// read the clock/RNG, which is the documented intent of those modes, D4).

import { DARK_PALETTE, type Palette } from '../core/types';
import type { FlowDir } from '../gen/flow';

// D4: seeding is a first-class, pluggable strategy.
//   number   -> pinned / reproducible
//   'time'   -> derive from the clock at mount (fresh each load) — the default
//   'random' -> non-deterministic per mount
export type SeedMode = number | 'time' | 'random';

export interface PulseOptions {
  /** glow brightness, 0..1 */
  intensity: number;
  /** pulse spacing density, 0..1 (higher = more, closer pulses) */
  density: number;
  /** CSS color of the travelling pulses */
  color: string;
  /** pulse travel speed (px/frame at 60fps) */
  speed: number;
  /** fraction of lanes that carry pulses at all, 0..1 (default 1) */
  laneFraction?: number;
}

export interface FlickerOptions {
  /** how many neon "tubes" drop out at once, 0..1 */
  amount: number;
  /** flicker timing speed */
  speed: number;
}

export interface CeliloMarkOptions {
  // --- letterform ---
  text: string;
  /** left-align the wordmark at this x (logical px); omit = centered */
  textInsetX?: number;
  /** width the wordmark is shrunk to fit; omit = derived from placement */
  textFitWidth?: number;
  font: string;
  fontWeight: number;
  // --- canvas size (logical CSS px; backing store is scaled by devicePixelRatio) ---
  width: number;
  height: number;
  // --- determinism (D4) ---
  seed: SeedMode;
  // --- theme ---
  palette: Palette;
  // --- flow generation ---
  streams: number;
  flowDir: FlowDir;
  /** trace geometry: snap to 45/90 vs smooth curves */
  geometry: '45/90' | 'smooth';
  clearance: number;
  /** probability a stream terminates at the obstacle, 0..1 */
  connectAtObstacle: number;
  /** pooling for falls/river flow, 0..1 */
  pooling: number;
  /** heading turbulence, 0..1 (scaled internally) */
  turbulence: number;
  /** fraction of bright/thick traces, 0..1 */
  brightPct: number;
  /**
   * Fraction of lee seeds used, 0..1 — the water filling the letterform's
   * flow-shadow. 1 fills it; 0 lets each letter merge with its own wake.
   * smooth geometry only (the 45/90 path gets these via the engine).
   */
  leeFill: number;
  /** size+glow of the via/pad node at each stream terminus, 0..1. 0 = none */
  junctionScale: number;
  /** opacity the letterform obstacle is drawn at, 0..1 */
  obstacleOpacity: number;
  // --- animation ---
  /** paint-in rate (events/frame) */
  paintSpeed: number;
  pulse: PulseOptions | false;
  flicker: FlickerOptions | false;
  // --- accessibility / performance (D6) ---
  /** skip the steady-state pulse loop when the user prefers reduced motion */
  respectReducedMotion: boolean;
  /** pause the animation loop while the canvas is offscreen or the tab is hidden */
  pauseWhenOffscreen: boolean;
}

// D5: the curated default celilo mark. Overrides merge over this.
export const CELILO_MARK_PRESET: CeliloMarkOptions = {
  text: 'celilo',
  font: 'Theia',
  fontWeight: 400,
  width: 1024,
  height: 360,
  seed: 'time',
  palette: DARK_PALETTE,
  streams: 250,
  flowDir: 'diagonal',
  geometry: '45/90',
  clearance: 1,
  connectAtObstacle: 1,
  pooling: 0,
  turbulence: 0,
  brightPct: 0.1,
  leeFill: 1,
  junctionScale: 1,
  obstacleOpacity: 0,
  paintSpeed: 1,
  pulse: { intensity: 0.33, density: 0.2, color: '#ffffff', speed: 0.15 },
  flicker: { amount: 0.75, speed: 0.3 },
  respectReducedMotion: true,
  pauseWhenOffscreen: true,
};

// Resolve a seed mode to a concrete uint32 seed for the generator.
export function resolveSeed(seed: SeedMode): number {
  if (typeof seed === 'number') return seed >>> 0;
  if (seed === 'random') return Math.floor(Math.random() * 0x1_0000_0000) >>> 0;
  return Date.now() >>> 0; // 'time'
}

// Public override shape: every field optional, and the nested pulse/flicker
// blocks may be given partially (or disabled with `false`). This is what
// renderCeliloMark / setOptions accept.
export type CeliloMarkOverrides = Partial<Omit<CeliloMarkOptions, 'pulse' | 'flicker'>> & {
  pulse?: Partial<PulseOptions> | false;
  flicker?: Partial<FlickerOptions> | false;
};

// Apply overrides over a given base, deep-merging the nested pulse/flicker
// blocks so a partial { pulse: { color } } keeps the base's other pulse values.
export function applyOverrides(
  base: CeliloMarkOptions,
  user: CeliloMarkOverrides = {},
): CeliloMarkOptions {
  const pulse = mergeSub(base.pulse, user.pulse);
  const flicker = mergeSub(base.flicker, user.flicker);
  return { ...base, ...user, pulse, flicker };
}

// Merge user overrides over the canonical preset.
export function mergeOptions(user: CeliloMarkOverrides = {}): CeliloMarkOptions {
  return applyOverrides(CELILO_MARK_PRESET, user);
}

function mergeSub<T>(base: T | false, override: Partial<T> | false | undefined): T | false {
  if (override === false) return false;
  if (override === undefined) return base;
  if (base === false) return override as T;
  return { ...base, ...override };
}
