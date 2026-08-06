# @celilo/visualizer

## 0.4.0

### Minor Changes

- abc64ea: Wordmark placement and sparse pulses. `textInsetX` left-aligns the text mask
  at a given x instead of centering (with `textFitWidth` to override the width
  the word shrinks to fit), and `pulse.laneFraction` gates what fraction of
  lanes carry pulses at all — the density knob bottoms out at one pulse per
  lane, so sparse looks were impossible. All three are optional and default to
  current behavior. First consumer: dj-incarnadine.org, which ships them as a
  bun patch until this lands.

### Patch Changes

- 5cf6821: Lint and typecheck every directory that ships code, not just the two apps
  (celilo#582).

  CI's biome and tsc gates named `apps/celilo` and `apps/wellspring` by hand, so
  `packages/*` — the code that runs on the fleet — was never inspected by either.
  This clears the ~290 lint violations and 17 type errors that accumulated there
  and adds a whole-repo gate so the next one fails its own PR.

  Behaviour changes worth naming:

  - `@celilo/capabilities` test files were never typechecked at all (`tsconfig`
    lacked `bun-types`, so every `bun:test` import was an unresolved module). They
    are now.
  - `@celilo/capabilities` `caddyfile.test.ts` matched on `[^]*?` — a negated
    _empty_ character class, which matches anything — now `[\s\S]*?`.
  - `@celilo/event-bus` `subscribe()` throws if the row it just wrote cannot be
    read back, instead of returning a non-null-asserted value.
  - `@celilo/cli`'s module-types generator emits `Record<string, never>` for a
    module with no config surface (`= {}` means "any non-nullish value", the
    opposite), and no longer emits trailing whitespace that made a formatter run
    turn `celilo module types check` red.

  Everything else is formatting and lint-rule compliance.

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
