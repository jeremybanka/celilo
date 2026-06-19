# @celilo/visualizer

Procedural, animated **celilo brand mark**. It rasterizes the celilo wordmark
into an obstacle and grows design-rule-correct PCB / TRON light-cycle trace
fields around the letterforms, then keeps the result "alive" with light pulses
and neon-tube flicker.

Design + decisions: [`apps/celilo/designs/CELILO_VISUALIZER.md`](../../apps/celilo/designs/CELILO_VISUALIZER.md).

## Status — Phase 1 (library landed)

This package currently contains the **DOM-free generator/render library** ported
from the `pcb-sculptor` prototype:

| Layer | What it does |
|---|---|
| `src/core/` | geometry primitives, palettes, seeded RNG (`mulberry32`), `ImageLike` buffers |
| `src/gen/` | the generators — `flow` (celilo-mode), `board`/`nets`/`components` (routed board), `events` (paint timeline) |
| `src/sim/` | the TRON light-cycle simulation (`runRace`) |
| `src/render/` | pure drawing onto `ImageLike` buffers (no DOM) |

Everything here is deterministic and DOM-free. The public surface is re-exported
from [`src/index.ts`](./src/index.ts).

**Not yet built (later phases):**

- **Phase 2** — the embeddable browser widget `renderCeliloMark(el, options)`
  (the only DOM-aware export) + the demo/dev route + `CELILO_MARK_PRESET`.
- **Phase 3** — wiring the live hero into the celilo-website Astro landing page.
- Headless text rasterization for build-time static assets — tracked as ISS-0124.

## Develop

```bash
bun test tests/      # unit + integration suites (45 tests)
bun run typecheck    # tsc --noEmit
```

Formatting follows the repo Biome style (single quotes, 2-space, width 100).
Lint coverage for `packages/*` is being wired up — see ISS-0133.
