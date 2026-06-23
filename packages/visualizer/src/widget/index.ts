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
export {
  NETWORK_DIAGRAM_DEFAULTS,
  type NetworkDiagramHandle,
  type NetworkDiagramOptions,
  renderNetworkDiagram,
} from './render-network-diagram';
export {
  ICON_BOARD_DEFAULTS,
  type IconBoardHandle,
  type IconBoardItem,
  type IconBoardWidgetOptions,
  renderIconBoard,
} from './render-icon-board';
