# Network Diagram Visualization (celilo-website slide 2)

## Context

The celilo-website landing page is becoming a scroll-driven, slide-style
presentation. Slide 1 is the animated hero (`@celilo/visualizer`'s
`renderCeliloMark`). Slide 2's message is:

> **"Your app is not isolated. It works in an ecosystem."**

We want its visual to use the same **silicon-trace motif** as the hero, but
instead of procedural art it should render a *deterministic architecture
diagram*: labeled "chips" for the pieces of a real deployment, laid out in a
specific arrangement and wired together with routed copper traces.

This is conceptually the visualizer's existing **"routed" board mode**, but with
**random placement + random nets replaced by a fixed layout + a fixed edge
list**.

## Decisions (locked 2026-06-20)

- **D1 — Lives in `@celilo/visualizer`** (not a new `packages/network-connection`,
  not inline in the website). It's the same motif and reuses the package's
  hardest internals; it's a new *deterministic generator mode* + widget, a
  sibling of `renderCeliloMark`. (If a third consumer ever appears, extract a
  shared engine then — YAGNI now.)
- **D2 — Canvas silkscreen labels.** Chip labels are drawn onto the canvas in
  monospace, like real PCB silkscreen, to match the hero's all-canvas look. The
  widget container carries an `aria-label` + an `sr-only` text list of the nodes
  and connections for accessibility (canvas text isn't readable by AT).
- **D3 — A client "crowd" outside the firewall.** ~5 *tiny, unlabeled* chips sit
  to the left of (outside) the firewall, each routing individually into it
  (fan-in). They read as "the public internet" hitting your single ingress and
  reinforce the "your app works in an ecosystem" message. Tiny + unlabeled keeps
  them clearly secondary to the seven named chips.
- **D4 — Diagram mode draws only chips + routed edges** on the plain board
  colour — NO random stream-fill (that's the hero's decorative mode). A diagram
  must read clearly.

## What we reuse (confirmed against the source)

| Piece | Reuse |
|---|---|
| `core/autorouter.ts` — DRC-aware A* 45/90 router | **As-is** (routes each edge between pins, around chips) |
| `render/raster.ts` — `drawComponent`, `drawTrace`, `drawNode` | **As-is** for chips/traces/junctions |
| `core/` (grid, geometry, palettes, rng), `gen/events.ts` (`traceToEvents`) | **As-is** |
| `ui/animator.ts` — paint-in + (optional) idle | **As-is** |
| `gen/board.ts` `generateBoard()` | **Pattern reused** — it does *place → stamp obstacles → nets → autoroute → events*. We keep stamp/autoroute/events; swap place+nets for deterministic. |
| `gen/components.ts` `placeComponents` (random), `gen/nets.ts` (random) | **Replaced** by deterministic placement + a fixed edge list |

## Design

### New: `gen/diagram.ts` — `generateDiagram(W, H, spec, opts)`

Pure, DOM-free, deterministic. Steps:
1. Map each node's grid `(col,row)` → a pixel rectangle (chip body) using even
   column/row spacing computed from `W`/`H` and the grid extent.
2. Build a `Component` per node (reusing the `Component`/`Pin` types). Pins are
   placed on the sides facing that node's edges (a node connected right gets a
   right-edge pin; up → top pin; etc.), with the outward `dir` set accordingly.
3. Stamp all chip bodies + pads into the obstacle map (same as `generateBoard`).
4. For each edge, `autoroute()` from the source's exit pin to the target's entry
   pin, around the stamped obstacles.
5. `traceToEvents()` over the routed polylines for the paint-in animation.
6. Return `{ components, traces, events, nodeBoxes }` (nodeBoxes = label anchors).

### New: `widget/render-network-diagram.ts` — `renderNetworkDiagram(el, spec, options)`

DOM-aware sibling of `renderCeliloMark`. Sizes the canvas, calls
`generateDiagram`, paints chips + traces (via `render/raster` + `Animator`),
then draws the **silkscreen labels** (monospace `fillText`, centered on/under
each `nodeBox`, in the palette's trace/pad colour). Honors
`prefers-reduced-motion` (paint once, no idle) and theme like the hero. Sets the
container `aria-label` + injects an `sr-only` list of nodes/edges. Returns a
`stop()/destroy()/setOptions()` handle.

### Spec shape (data-driven — the topology is just this object)

```ts
interface DiagramNode {
  id: string;            // 'app'
  label?: string;        // 'Your app' — omitted for mini nodes (the user crowd)
  col: number;           // grid column
  row: number;           // grid row
  emphasis?: boolean;    // brighter chip + ring (the hub)
  mini?: boolean;        // small chip with no label (e.g. a 'user')
}
interface DiagramEdge { from: string; to: string }  // node ids
interface DiagramSpec { nodes: DiagramNode[]; edges: DiagramEdge[] }
```

## Topology (approved 2026-06-20)

A client crowd outside the firewall, then a left-to-right spine following the
real request/data path, with **Your app** as the emphasized hub:

```
  ▪                                          ┌─────────────────┐
   ╲                                         │  Authentication │  col3,row1
  ▪ ╲                                        └────────▲────────┘
   ╲ ╲                                                │
  ▪──┼──▶┌──────────┐   ┌────────────┐   ┌────────────┴┐   ┌──────────┐   ┌────────┐
   ╱ ╱   │ Firewall │──▶│ Web Server │──▶│ ░YOUR APP░  │──▶│ Database │──▶│ Backup │
  ▪ ╱    └──────────┘   └────────────┘   └──────┬──────┘   └──────────┘   └────────┘
   ╱      col1,row2       col2,row2        col3,row2         col4,row2     col5,row2
  ▪                                              │
 users                                   ┌───────▼─────────┐
 col0                                    │   Monitoring    │  col3,row3
 (outside)                               └─────────────────┘
```

The five `▪` are tiny unlabeled "user" chips (col 0, rows 0–4), each fanning
into the firewall.

```ts
const ECOSYSTEM: DiagramSpec = {
  nodes: [
    // the public — a little crowd of clients outside the firewall (D3)
    { id: 'u1', col: 0, row: 0, mini: true },
    { id: 'u2', col: 0, row: 1, mini: true },
    { id: 'u3', col: 0, row: 2, mini: true },
    { id: 'u4', col: 0, row: 3, mini: true },
    { id: 'u5', col: 0, row: 4, mini: true },
    // the deployment
    { id: 'firewall',   label: 'Firewall',       col: 1, row: 2 },
    { id: 'web',        label: 'Web Server',     col: 2, row: 2 },
    { id: 'app',        label: 'Your app',       col: 3, row: 2, emphasis: true },
    { id: 'auth',       label: 'Authentication', col: 3, row: 1 },
    { id: 'db',         label: 'Database',       col: 4, row: 2 },
    { id: 'monitoring', label: 'Monitoring',     col: 3, row: 3 },
    { id: 'backup',     label: 'Backup',         col: 5, row: 2 },
  ],
  edges: [
    { from: 'u1', to: 'firewall' },
    { from: 'u2', to: 'firewall' },
    { from: 'u3', to: 'firewall' },
    { from: 'u4', to: 'firewall' },
    { from: 'u5', to: 'firewall' },
    { from: 'firewall', to: 'web' },
    { from: 'web',      to: 'app' },
    { from: 'app',      to: 'auth' },
    { from: 'app',      to: 'db' },
    { from: 'app',      to: 'monitoring' },
    { from: 'db',       to: 'backup' },
  ],
};
```

## Implementation plan

1. `gen/diagram.ts` (`generateDiagram`) + types; unit tests (deterministic →
   golden-ish: stable component count, every edge produces a non-null route,
   45/90 geometry holds). Pure, `bun test`-able with no DOM.
2. Silkscreen label drawing + `widget/render-network-diagram.ts`; export from
   `src/index.ts` and `widget/index.ts`.
3. A `NetworkDiagram.astro` component in celilo-website embedding it, as slide 2,
   with the new title and the `ECOSYSTEM` spec.
4. Verify in chromium (both themes), confirm routes are legible and idle CPU is 0.

## Testing

- Unit (`bun test`): `generateDiagram` is deterministic for a fixed spec — assert
  component count == node count, each edge routes (non-null, endpoints land on
  the right pins), traces obey 45/90.
- Visual: render the `ECOSYSTEM` spec, screenshot both themes, eyeball legibility
  + no overlapping labels/traces.

## Legibility — resolved (see D4)

Diagram mode draws **only** the chips + their routed edges on the plain board
colour — no random stream-fill. The hero's dense decorative streams stay in
`renderCeliloMark`; the diagram stays readable.
