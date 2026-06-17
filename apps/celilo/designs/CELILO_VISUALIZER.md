# Celilo Visualizer

## Context

We have a standalone procedural-art generator at `../pcb-sculptor` that grows
animated, design-rule-correct PCB / "TRON light-cycle" trace fields around an
obstacle. It already ships a first-class **`celilo` generator mode**: it
rasterizes the word "celilo" (configurable text / font / weight) into an
obstacle mask, grows flow-traces around the letterforms, and keeps the result
"alive" with light pulses + neon-tube flicker. Recent commits ("font weight
knob for the celilo text", "configurable text font (Theia 400)") confirm it was
built with celilo branding as the target.

We want to bring this into the `infra` monorepo and release it as
**`@celilo/visualizer`**, so the `*.celilo.computer` web properties can carry a
distinctive, animated brand mark.

### Which celilo properties this serves

celilo controls three **first-party** web surfaces (it renders their HTML):

| Module | Surface | Hostname |
|---|---|---|
| `celilo-website` | Static Astro documentation / landing site | `celilo.computer` |
| `celilo-apt-repo` | Bun HTTP server serving the apt index page | `apt.celilo.computer` |
| `celilo-registry` | Module registry search/download UI | `registry.celilo.computer` |

Third-party apps celilo *deploys* (forgejo, authentik, npm-cache-node) have
their own upstream UIs; only authentik's login page is realistically brandable,
and it's out of scope for this first pass.

The **primary target** is a live animated hero on `celilo-website`.

## User's Vision

> "I have developed a logo system for a bunch of the celilo web-site/properties
> that will provide some really beautiful treatments for the *.celilo.computer
> sites."

Decisions captured in the evaluation conversation (2026-06-15):

- **Output mode: Live animated hero.** The treatment should run in the browser
  — animated pulses + neon flicker on a canvas — not just a baked static image.
  (A static-asset path is a possible *later* addition; not this pass.)
- **Integration: Bun/Biome workspace package.** Land it as
  `packages/visualizer` on celilo's existing toolchain (Bun + Biome +
  `bun test`), consistent with the rest of the monorepo — not vendored as a
  separate npm/Vite/Vitest island.

## What `pcb-sculptor` is today

~2,900 LOC of TypeScript, 6 Vitest suites. **Library-shaped** — the only
DOM-aware layer is `ui/`:

| Layer | DOM? | Deterministic? | Role |
|---|---|---|---|
| `core/` (image, grid, autorouter, rng, types) | No | Yes (seeded RNG) | Geometry primitives |
| `gen/` (flow, board, nets, components, events) | No | Yes | The generators |
| `sim/` (lightcycle, runner) | No | Yes | TRON simulation |
| `render/raster.ts` | No | Yes | Draws onto plain `ImageLike` buffers |
| `ui/animator.ts` | Yes (canvas) | — | `play()` paints, `pulse()` keeps alive, `playLive()` infinite |
| `ui/app.ts`, `ui/controls.ts` | Yes | — | The control-panel **dev tool** (not shipped) |

The celilo hero is, concretely, the sequence `ui/app.ts#run()` already runs for
celilo-mode:

1. `buildTextMask(text, W, H, font, weight)` → boolean obstacle mask
   *(uses a DOM `<canvas>` to rasterize text — the one DOM dependency in the
   otherwise-pure generate path)*
2. `generateFlow(W, H, { ...flowOpts, obstacleMask })` → streams + paint events
3. `animator.play(base, events, ...)` → paints the traces in
4. `animator.pulse(base, streams, { speed, intensity, density, color, flicker,
   flickerSpeed })` → steady-state "alive" loop, reads its knobs live each frame

## Design Decisions

### D1 — Package shape: library + thin embeddable widget, demo stays a dev tool

**Package name: `@celilo/visualizer`** (RESOLVED 2026-06-15 — consistent with
the other `@celilo/*` workspace packages). It exposes two things and nothing
else as public API:

1. **`renderCeliloMark(canvasOrEl, options)`** — the embeddable hero. Mounts on
   a host element / canvas, runs the paint-then-pulse animation, returns a
   handle with `stop()` / `destroy()` (and likely `setOptions()` for live knob
   changes). This is what `celilo-website` imports.
2. The **generator/render library** (`gen` + `render` + `core`) re-exported for
   advanced use (and to keep a future static-asset path open).

The rich control-panel (`ui/app.ts` + `ui/controls.ts`) is **kept as a dev/demo
route**, NOT part of the shipped widget surface. Per CLAUDE.md Rule 10.5, the
widget entrypoint is a thin adapter over the library.

**Demo "Export Config" button (RESOLVED 2026-06-16).** The demo gets an
**Export Config** button that serializes the current knob state into the exact
`options` JSON object `renderCeliloMark(el, options)` accepts. Workflow: tune the
mark visually in the demo → click Export → copy the JSON → paste it as the
second argument at the call site. This makes the demo the canonical authoring
tool for a surface's config (including pinning a `seed` you liked — see D4). The
emitted artifact is a plain JSON options object (framework-agnostic), not a code
snippet.

### D2 — Toolchain conversion (npm/Vite/Vitest → Bun/Biome/bun test)

- Tests: port 6 Vitest suites to `bun test`. The suites are
  `core`/`gen`/`sim`-level and DOM-free, so this is mechanical (mostly
  `describe/it/expect` compatibility, which Bun's runner supports). `pngjs`
  fixture-loading in node-side tests stays (it's an npm dep, resolves fine).
- Lint/format: adopt repo Biome config; expect a formatting pass + a handful of
  rule fixes.
- Build: the widget needs a browser bundle. celilo-website is Astro, which can
  import a TS package directly (Vite under the hood), so the package may not
  need its own bundler — it can ship `.ts`/ESM and let the consuming site
  bundle it. **Open question — see Q in Testing/Build.**

### D3 — The DOM dependency in text rasterization

`buildTextMask()` uses a DOM `<canvas>` to turn text into a pixel mask. For the
**live browser hero this is fine** — the browser has canvas. We keep
`buildTextMask` in the widget (DOM) layer, leaving `gen`/`render`/`core` pure.
*(A future headless/static-asset path would swap this for satori/node-canvas;
explicitly out of scope now but the boundary is drawn so it stays possible.)*

**Tracked as [[ISS-0124]]** (filed 2026-06-16) — abstract text→mask
rasterization behind an interface with a headless (satori/node-canvas)
implementation. Advantages: unblocks the build-time static-asset path
(favicon/OG/static mark), removes the last DOM coupling from the generate
pipeline, and makes the whole path unit-testable in `bun test` with no canvas
shim. Scope is narrow (the rasterizer primitive); the static-asset deliverable
builds on top of it.

### D4 — Seed: time/date-derived default, pluggable strategy

**RESOLVED 2026-06-15/06-16:** the trace routing is fresh on every visit by
default, and the **seeding strategy is a first-class, pluggable config option**
(not a hardcoded `Date.now()`). The *word* "celilo" (the letterform obstacle) is
the constant that makes it a recognizable mark; the routing grown around it is
deliberately novel each time, like a living circuit.

`options.seed` accepts (RESOLVED 2026-06-16 — pluggable modes):

- **a `number`** — pinned / reproducible (demo "Export Config" can bake in a seed
  you liked; tests + golden images use this).
- **`"time"`** — derive from the clock at mount (the live-hero default; fresh
  each load).
- **`"random"`** — non-deterministic per mount.

This keeps the default behavior (fresh each load) while making fixed and explicit
modes proper, documented options rather than an override hack.

Note: this is browser-side runtime code, so `Date.now()` is fine here — the
CLAUDE.md prohibition on `Date.now()`/`Math.random()` applies only to Workflow
scripts, which this is not.

### D5 — Default visual config

Lock a curated default config (font=Theia/weight, palette, pulse speed/density,
flicker amount, flow turbulence) as the canonical celilo mark, exposed as a
named export (e.g. `CELILO_MARK_PRESET`). The widget accepts overrides but the
preset is the brand default.

**Theia font: RESOLVED 2026-06-15** — Theia already ships with both
`celilo-website` and `celilo-registry`, so the `@font-face` is already present on
the surfaces that will host the mark. The widget must ensure the font is loaded
*before* `buildTextMask()` rasterizes (use `document.fonts.ready` /
`FontFace.load()` so the obstacle mask isn't built against a fallback font on
first paint).

### D6 — Performance / accessibility for an always-on hero

A perpetual `requestAnimationFrame` pulse loop on a landing page has costs:

- Honor `prefers-reduced-motion`: fall back to the painted-but-static mark (run
  `play()` to completion, skip `pulse()`).
- Pause the rAF loop when the canvas is offscreen (IntersectionObserver) or the
  tab is hidden (visibilitychange) — the animator currently runs unconditionally.
- Size/resolution: the celilo board is 1024×360; the widget should accept a
  target size and handle devicePixelRatio.

These are widget-layer additions, not in pcb-sculptor today.

## Implementation Plan

### Phase 1 — Land the code as a workspace package
- Copy `pcb-sculptor/src/{core,gen,sim,render}` into `packages/visualizer/src/`.
- **Drop the committed `.js` build artifacts** — pcb-sculptor tracks 16 compiled
  `src/**/*.js` next to their `.ts`; only `.ts` comes over.
- Add `packages/visualizer/package.json` as `@celilo/visualizer`, wired into the
  Bun workspace.
- Port the 6 Vitest suites to `bun test`; get them green.
- Biome pass.

### Phase 2 — Build the embeddable widget
- New `packages/visualizer/src/widget/` (DOM layer): `renderCeliloMark()` +
  `buildTextMask()` (moved from `ui/app.ts`) + the paint→pulse orchestration
  (extracted from `ui/app.ts#run()`, celilo-mode path only).
- `CELILO_MARK_PRESET` default config (D5).
- Pluggable `options.seed` (`number` | `"time"` | `"random"`, D4).
- prefers-reduced-motion + offscreen-pause + DPR handling (D6).
- Keep `ui/app.ts`/`controls.ts` as `packages/visualizer/demo/` dev route
  (`bun run dev`) for tuning the preset; add the **Export Config** button that
  emits the `options` JSON (D1).

### Phase 3 — Wire into celilo-website
- Import `@celilo/visualizer` in the Astro site; mount the hero on the landing
  page with the pinned-seed preset.
- Ship the Theia `@font-face` (pending D5 font-license answer).
- Verify against `prefers-reduced-motion` and a Lighthouse pass.

### Phase 4 (DEFERRED — not this pass) — apt-repo / registry marks, static-asset path
- **Explicitly out of scope** (decided 2026-06-15). Two independent later
  efforts, noted so the package API doesn't foreclose them:
  - **apt-repo / registry marks** — mount the same live widget on
    `apt.celilo.computer` and `registry.celilo.computer`.
  - **Static-asset path** — bake the mark to PNG/SVG at build time for
    favicon + OG/social-share images; requires a headless text-rasterizer
    swap (node-canvas/satori) for `buildTextMask` (see D3).

## Testing Strategy

- **Unit (`bun test`)**: the ported `core`/`gen`/`sim` suites — geometry gates,
  deterministic generation under a fixed seed, flow-stream behavior.
- **Widget**: a smoke test that `renderCeliloMark()` mounts, paints, and
  `destroy()` tears down the rAF loop (jsdom or a minimal canvas shim — TBD).
- **Visual**: the demo route is the human-in-the-loop check for the preset;
  optionally a golden-image PNG export comparison for the painted (pre-pulse)
  frame at a fixed seed.
- **celilo-website**: manual verification of the live hero + reduced-motion
  fallback before merge.

**Build output: RESOLVED 2026-06-15 — ship raw ESM/.ts; the consuming site
(Astro/Vite) bundles it.** No bundler in the package itself for this pass. If a
later non-bundler surface needs a prebuilt IIFE/ESM bundle, add the build step
then.

## Critical Files

**Source (incoming from `../pcb-sculptor`):**
- `src/gen/flow.ts` — `generateFlow()` / `createFlowEngine()`, the celilo-mode generator
- `src/gen/events.ts` — `traceToEvents()`, paint timeline
- `src/render/raster.ts` — `drawObstacleMask()` etc., pure buffer drawing
- `src/ui/animator.ts` — `play()` / `pulse()` / `playLive()`, the animation engine
- `src/core/{image,grid,rng,types}.ts` — primitives
- `src/ui/app.ts#run()` (celilo branch) + `buildTextMask()` — the orchestration to extract

**New (this work):**
- `packages/visualizer/src/widget/render-celilo-mark.ts` — public widget entrypoint
- `packages/visualizer/src/widget/preset.ts` — `CELILO_MARK_PRESET`
- `packages/visualizer/package.json` — `@celilo/visualizer`
- `modules/celilo-website/site/` — hero integration (Phase 3)

**Reference:**
- `../pcb-sculptor/spec/SPECIFICATION.md` — full product/technical spec + gates
- `../pcb-sculptor/README.md` — build order, hard rules, knobs

## Resolved Decisions

1. **Package name** — `@celilo/visualizer`. ✓ (D1)
2. **Seed** — fresh routing every load by default; **pluggable strategy**
   (`number` | `"time"` | `"random"`), the word is the constant. ✓ (D4)
3. **Theia font** — already shipped with celilo-website + celilo-registry; widget
   awaits font load before rasterizing. ✓ (D5)
4. **Build output** — raw ESM, Astro/Vite bundles it. ✓ (D2/Testing)
5. **Scope** — first pass is **the celilo-website hero only** (Phases 1–3).
   apt-repo/registry marks AND the static favicon/OG-image path are explicitly
   **deferred to a later pass** (Phase 4). The package API is designed not to
   foreclose either. ✓
6. **Demo Export Config** — demo emits the `options` JSON to paste at a call
   site; demo is the canonical config-authoring tool. ✓ (D1)
7. **Headless rasterizer** — abstract text→mask behind a headless impl; tracked
   as **[[ISS-0124]]** (later effort, not this pass). ✓ (D3)
