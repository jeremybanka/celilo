// @celilo/visualizer/widget — the DOM-aware embeddable surface.

export { type CeliloMarkHandle, renderCeliloMark } from './render-celilo-mark';
export {
  applyOverrides,
  CELILO_MARK_PRESET,
  type CeliloMarkOptions,
  type CeliloMarkOverrides,
  type FlickerOptions,
  mergeOptions,
  type PulseOptions,
  resolveSeed,
  type SeedMode,
} from './preset';
export { buildTextMask, ensureFontLoaded } from './text-mask';
export { Animator, type PlayOptions } from './animator';
