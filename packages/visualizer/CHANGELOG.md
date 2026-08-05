# @celilo/visualizer

## 0.3.0

### Minor Changes

- 849e20e: Make the mark's steady-state pulse affordable on a large canvas.

  The glow was a per-pulse `shadowBlur` — one blur pass for every travelling
  dot, which on a viewport-wide mark is ~850 blurs a frame and dominated the
  loop. It is now two concentric alpha-stepped rings, each filled as a single
  batched path. `pointAt` also binary-searches the cumulative-length array
  instead of walking it; a smooth stream carries hundreds of points and that
  scan ran per pulse per frame.

  Note a batched path with a shadow is NOT the shortcut it looks like: the
  shadow's bounding box then spans the whole canvas and measures worse than
  the per-dot version.

  Visual note: a ring has a hard outer edge where a shadow tapered off. The
  halo is kept wide and faint so the step lands near 10% alpha, but the glow
  is very slightly crisper than before.

### Patch Changes

- a3e5233: Treat an explicit empty `text` as "no wordmark" instead of falling back to
  `celilo`. `renderCeliloMark` used `opts.text || 'celilo'`, so a caller asking
  for a bare curtain — a narrow decorative strip, say — silently got `celilo`
  stamped across it.

## 0.2.0

### Minor Changes

- 0f9eed4: feat(visualizer): fill an obstacle's flow-shadow with lee seeds so shapes stay readable

  Edge-seeded flow streams stop AT an obstacle, so a rock/letter merged with its own
  downstream wake and became unreadable. Add `leeSeeds` (sources just beyond the
  obstacle's downstream faces) exposed on `FlowEngine`, a `leeFill` option (0..1
  fraction of the flow-shadow to fill), and a `stoneRim` palette colour for the
  obstacle outline. Also adds the `/flow` demo page (`demo/flow.html` + `flow.ts`)
  with a bundled-font dropdown (Theia brand font + Fira Sans, licenses included).

  New public API is additive (`FlowOptions.leeFill`, `FlowEngine.leeSeeds`,
  `Palette.stoneRim`).
