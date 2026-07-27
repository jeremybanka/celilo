# @celilo/visualizer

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
