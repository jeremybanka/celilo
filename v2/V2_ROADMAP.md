# V2 Roadmap — How the v2 Design Docs Fit Together

## Status

**Draft.** 2026-05-13. Coordinating doc for the six v2 design
documents. Names dependencies, proposes implementation ordering, and
calls out which pieces want to ship together vs. independently.

## The six docs

| Doc | One-line | Standalone? |
|---|---|---|
| [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] | `--alpha` / `--promote` flags in `scripts/publish.ts`. ~100 LoC. | Mostly; depends on BUILD_BUS for the `-beta` extension. |
| [[v2/PUBLILO_CLI.md]] | Graduate `scripts/publish.ts` into `celilo publish ...` with changesets. Also relocates `cele2e` → `celilo test`. | Mostly; some Phase 6 work depends on MODULES_SHIP_E2E_FIXTURES. |
| [[v2/MODULES_SHIP_E2E_FIXTURES.md]] | Modules own their e2e variants; cele2e fetches from celilo.computer. Kills four of five npm-consumer bug classes. | Mostly self-contained but big in scope. Has open architectural questions still being resolved. |
| [[v2/NPM_CACHE_NODE.md]] | Self-hosted npm proxy + write-through publish + security scan + peer chain. | Most independent of the six. Phase 1 ships alone; Phase 3+ ties into BUILD_BUS + PUBLILO. |
| [[v2/BUILD_BUS.md]] | Cross-machine publish-event flow via signed HTTP webhooks. Owns the validation-signal protocol. | Largest dependency surface — nearly everything else gets richer when it lands. Most speculative. |
| [[v2/MANAGEMENT_AS_NETAPP.md]] | celilo-mgmt becomes a real module. apt/brew replaces install.sh. Self-update via BUILD_BUS subscriber. | Depends on BUILD_BUS for self-update; can ship the module + apt/brew without BUILD_BUS but loses self-update. |

## Dependency graph

Reading direction: arrow means "depends on / unlocks." Multiple arrows
into a doc mean it benefits from all listed predecessors but doesn't
necessarily *require* them.

```
                                                             ┌──────────────────────┐
                                                             │   PUBLILO_CLI.md     │
                                                             │                      │
   ┌─────────────────────────────────┐               ┌─────► │  • celilo publish    │
   │ FIRST_PUBLILO_ALPHA_TAGGING.md  │               │       │  • celilo test       │
   │                                 │               │       │  • changesets        │
   │  • --alpha flag                 │ ─── absorbed ─┘       │  • plan/execute      │
   │  • --promote                    │     into              │                      │
   │  • (later) --promote-beta       │                       └─────────┬────────────┘
   └────────────┬────────────────────┘                                 │
                │                                                      │
                │ -beta gating depends on signals from ▼               │
                │                                                      ▼
                │                              ┌─────────────────────────────────────┐
                │                              │            BUILD_BUS.md             │
                │                              │                                     │
                └─────────────────────────────▶│  • registry-emitted publish events  │
                                               │  • Caddy-fronted HTTP receiver      │
                                               │  • on_upstream_publish hook         │
                                               │  • verify.passed/failed signals     │◀──┐
                                               │  • build-box / mgmt-box / cache     │   │
                                               │    subscriber roles                 │   │
                                               └────────────┬──────────────┬─────────┘   │
                                                            │              │             │
                                                            │              │             │
                                                            ▼              ▼             │
                                              ┌─────────────────────┐ ┌──────────────────┴─┐
                                              │ MANAGEMENT_         │ │  NPM_CACHE_NODE.md │
                                              │ AS_NETAPP.md        │ │                    │
                                              │                     │ │ • read-through     │
                                              │ • celilo-mgmt is    │ │   cache            │
                                              │   a module          │ │ • write-through    │
                                              │ • apt/brew install  │ │   publish + policy │
                                              │ • on_upstream_      │ │ • PATCH signal     │
                                              │   publish self-     │ │   endpoint         │
                                              │   update hook       │ │ • security scan    │
                                              └─────────────────────┘ │ • peer chain       │
                                                                      └────────────────────┘

                                ┌──────────────────────────────────┐
                                │ MODULES_SHIP_E2E_FIXTURES.md     │
                                │                                  │
                                │  • cele2e fetches from registry  │
                                │  • monorepo dev via --local      │
                                │  • Q1: Path A vs B (open)        │
                                │  • Q2: e2e/ dir (open)            │
                                │  • Q3: caching (open)             │
                                └──────────────────────────────────┘
                                          ▲          ▲
                                          │          │
                                          │          └── enables PUBLILO_CLI.md Phase 6
                                          │              (celilo publish e2e)
                                          └── celilo-mgmt's own e2e fixture (Mgmt as Netapp)
```

## Proposed implementation order — four waves

Each wave is a coordinated set of changes that should ship together
because they share architectural decisions. Within a wave the order
matters; between waves you can ship the earlier wave's value before
starting the next.

### Wave 1 — Quick wins, no synergy lost

**Ships independently. Get them out of the way.**

1. **[[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] decisions 1-5** — the
   `--alpha` and `--promote` (alpha → real) flags in
   `scripts/publish.ts`. ~100 LoC. Stops burning real version numbers
   on iteration without waiting for anything else.
2. **[[v2/NPM_CACHE_NODE.md]] Phase 1** — the standalone read-through
   cache as a celilo module. Shipping this gives security wins
   (cached integrity verification, future scan target) and stands up
   the substrate that later waves use.
3. **[[v2/MODULES_SHIP_E2E_FIXTURES.md]] settled decisions S1-S7** —
   anything in the "Settled" section is path-agnostic.
   `cele2e build-infra --from-registry` and `--local <path>` can
   ship without Path A vs B being resolved.

Wave 1 takes maybe a week of focused work. None of it commits to
later architectural decisions. All of it is reversible.

### Wave 2 — Publilo CLI + e2e migration first cut

**Coordinated. Decisions across both docs need alignment.**

4. **[[v2/PUBLILO_CLI.md]] Phases 1-3** — the directory skeleton, the
   plan/execute split, and absorbing the alpha-tagging logic. Also
   the `cele2e` → `celilo test` rename (just an alias for now).
5. **[[v2/MODULES_SHIP_E2E_FIXTURES.md]] Q1-Q4 resolution + Phase 2
   migration** — pick Path A or B (or hybrid) based on the
   namecheap-dns migration's actual costs. Migrate one or two modules.

Why coordinated: `celilo publish e2e` (the absorbed
`cele2e build-infra`) needs to know what publishing a module's e2e
content looks like — which depends on Q1's answer. If we pick the
wrong CLI shape and have to redo it after Q1 lands, that's churn.

Wave 2 might be 2-3 weeks. Major design decisions resolve in
this wave; the rest of the v2 work depends on the shapes settled here.

### Wave 3 — Build bus + write-through publish + alpha→beta

**Tightly coupled trio. Ship together.**

6. **[[v2/BUILD_BUS.md]] Phases 1-4** — the cross-machine event
   protocol, registry-side publishing of events, subscriber daemon
   behind Caddy, module hooks. Set the protocol shape so everything
   downstream can reliably use it.
7. **[[v2/NPM_CACHE_NODE.md]] Phase 3** — write-through publish. Now
   `celilo publish` targets the cache node first.
8. **[[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] decision 6 (the `-beta`
   extension)** — the two-stage promotion. Validation signals flow
   through BUILD_BUS Phase 5 (the PATCH endpoint) on the cache node
   (NPM_CACHE_NODE Phase 5).
9. **[[v2/NPM_CACHE_NODE.md]] Phase 5** — the PATCH signal endpoint
   on the cache node. Forwarding policy reads signals when deciding
   alpha → upstream promotion.

Why coupled: the event schema (BUILD_BUS), the publish-target shape
(NPM_CACHE_NODE), and the dist-tag semantics (FIRST_PUBLILO) all share
the same vocabulary. Designing them in parallel surfaces protocol
conflicts before they're load-bearing.

Wave 3 is the most ambitious. Probably 3-4 weeks. Delivers the
"fix flows automatically" promise — alpha → consumer verifies →
beta → real, end to end.

### Wave 4 — Big migrations

**Lower-risk now that the substrate's there.**

10. **[[v2/MANAGEMENT_AS_NETAPP.md]] all phases** — celilo-mgmt as a
    module, apt/brew, backup hooks, `on_upstream_publish` for
    self-update. Depends on BUILD_BUS for the self-update hook.
11. **[[v2/MODULES_SHIP_E2E_FIXTURES.md]] Phase 3** — migrate the
    remaining ~10 first-party fixtures, one per PR, using the path
    resolved in Wave 2.
12. **[[v2/PUBLILO_CLI.md]] Phase 6** — absorb `cele2e build-infra`
    into `celilo publish e2e` (per the Wave 2 migration's outcome).
13. **[[v2/NPM_CACHE_NODE.md]] Phases 2 + 4 + 6** — security scan,
    peer chaining, LLM scan. Each independent.

Wave 4 is mostly grind, not design. Several PRs can land in parallel.
2-3 weeks elapsed time.

## Total timeline estimate

Wave 1: ~1 week. Wave 2: ~2-3 weeks (mostly waiting on Q1 evidence).
Wave 3: ~3-4 weeks (real engineering). Wave 4: ~2-3 weeks parallel
grind.

Total: 8-11 weeks elapsed if waves don't overlap. Could compress to
6-8 weeks if Wave 4 is partially parallelized with Wave 3.

These are optimistic; real timelines depend on what Q1 reveals in
Wave 2 and what BUILD_BUS surprises in Wave 3.

## Quick sanity checks for the ordering

**Does anything in a later wave invalidate something in an earlier
wave?**
- Wave 1's alpha flags work without BUILD_BUS. When BUILD_BUS lands
  (Wave 3), alpha gets the `-beta` extension on top. No conflict.
- Wave 1's NPM_CACHE_NODE Phase 1 is read-only. When Wave 3 adds
  write-through, that's additive. No conflict.
- Wave 1's S1-S7 in MODULES_SHIP_E2E_FIXTURES don't commit to Q1-Q4.
  Wave 2 resolves them. No conflict.

**Can any wave ship before the prior wave finishes?**
- Wave 1 → Wave 2: Wave 1's Phase 1 of NPM_CACHE_NODE is helpful for
  Wave 2's `celilo publish` (gives it a private write target) but
  isn't required. So they can overlap.
- Wave 2 → Wave 3: Wave 3 depends on Wave 2's CLI shape. Probably
  shouldn't overlap.
- Wave 3 → Wave 4: Wave 4 depends on Wave 3's BUILD_BUS. Probably
  shouldn't overlap.

So the dependency chain is: Wave 1 (parallel-shippable) → Wave 2
(sequential) → Wave 3 (sequential) → Wave 4 (parallel-shippable).

## What this roadmap does NOT commit to

- **A start date.** Operator decides when v2 work begins.
- **A specific Q1 answer for MODULES_SHIP_E2E_FIXTURES.** Wave 2 picks
  based on migration evidence.
- **Whether the build-bus signature is HMAC or asymmetric.** Wave 3
  Phase 1 decides.
- **Whether apt repo is `apt.celilo.computer` or hosted by an NPM
  cache node.** Wave 4 picks.

These are intentionally open. Closing them prematurely is the kind of
move that produced the npm-consumer bug class on 2026-05-12.

## Related

- All six v2/*.md design docs.
- [[project-publilo-vision]] — the memory entry that triggered this
  set.
- [[project-build-bus-vision]] — the memory entry that anchored the
  most ambitious piece.
- [[project-management-as-netapp]] — the memory entry for the
  management-server refactor.
