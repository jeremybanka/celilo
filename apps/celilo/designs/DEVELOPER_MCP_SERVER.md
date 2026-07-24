# Developer MCP Server — `@celilo/mcp-dev-server`

## Context

celilo has **one** MCP server today: `@celilo/mcp-server` (display name
`celilo-e2e`), a dev/ops tool that drives long `cele2e` runs and inspects the
test environment over the event bus. It answers *"help me operate / test celilo."*

There is a second, unmet need: *"help me **adapt my application** to be deployed
by celilo."* A developer with an app (a web service, a daemon, a static site)
wants to wrap it as a celilo **module** — write the `manifest.yml`, integrate the
right capabilities, write hooks against the primitives, and test it so that when
it deploys to a real fleet it **Just Works The First Time™**.

Today that knowledge is spread across code (`packages/capabilities`,
`apps/celilo/src/manifest`) and prose (`MODULE_PRIMITIVES.md`,
`MODULE_DEVELOPMENT_GUIDE.md`, `CELILO_SUBSYSTEMS.md`, `GLOSSARY.md`). A developer's
coding agent, working in **the developer's own repo**, has none of it checked out.

## The persona (settled by [openspec/changes/cele2e-consumer-tool/proposal.md](../../../openspec/changes/cele2e-consumer-tool/proposal.md))

PR #318 made the framing canonical. `@celilo/e2e` — and by extension this whole
authoring surface — has two users, but really one that matters:

> **use-case 1**: a customer developing *their own* module, in *their own* repo,
> to work with the celilo deployment system (byoi is the poster child). This is a
> published **Consumer Tool** with **zero monorepo awareness**.

That persona *is* this server's user. It is the reason an MCP server is the right
shape: **the value is delivering celilo's authoring knowledge into a foreign
repo** — where "just read the docs" fails because the docs aren't there. MCP
resources are that delivery mechanism; a few tools add the tight authoring loop.

## User's vision (verbatim intent)

> A DEEP understanding of the API for creating a celilo module — understands
> `manifest.yml`, how to integrate with EVERY capability, the API for writing
> hooks, and how to FULLY e2e test the module under construction so that when it
> is deployed to production, it Just Works The First Time™.

## Design decisions

**D1 — Separate server, not an extension of `celilo-e2e`.** A new
`packages/mcp-dev-server` (`@celilo/mcp-dev-server`, display `celilo-dev`). Clean
scope split (authoring vs ops), and it copies the ~130-line hand-rolled JSON-RPC
stdio transport from `mcp-server` rather than pulling the MCP SDK (same rationale:
keep it dependency-light).

**D2 — Knowledge = MCP *resources*; actions = MCP *tools*.** The server is a
**delivery + validation layer over surfaces that already exist**, not new
machinery. It re-serves docs and generates contracts; it does not reimplement
manifest validation, the capability registry, or the hook contract.

**D3 — Capability contracts served as the raw `.ts` interface + version.** The
TypeScript interface *is* the contract — zero drift, always current, LLM-readable.
`describe_capability` returns the interface file's contents plus the contract
version and which core module(s) provide it. No hand-maintained JSON schemas per
capability.

**D4 — `scaffold_module` is capability-wired, TESTABLE, and follows #318's
conventions.** The developer names the capabilities the module provides/requires;
the scaffold emits a `manifest.yml` (with those `provides:`/`requires:` blocks) and
`scripts/` hooks wired to the chosen capabilities via `@celilo/capabilities`. Each
hook is generated in the **testable injectable-deps shape** real modules use (an
exported `<id><Hook>(deps)` fn + a thin `defineHook` wrapper), with a **`bun test`
unit test alongside it** (mocking the injected deps — no harness needed). Per #318
**Q2** there is **no `e2e/` directory**: the cele2e end-to-end **stub** goes in
`tests/<id>.e2e.test.ts` (skipped), seed data in `seed/`, zone in
`requires.system.zone`, any test-env-only concern in an `e2e:` block in
`manifest.yml`.

*Revised 2026-07-18 after the first real run (tango-nexus): the original scaffold
emitted an empty `tests/.gitkeep` and direct (non-testable) hooks, so the
generated module shipped with no tests and the author skipped writing one. Root
cause: nothing in the flow **produced** a test. The fix generates the test, in the
shape that makes it easy — and crucially, hook unit tests need **none** of D5's
deferred harness.*

**D5 — Hook *unit* tests ship now; the e2e-*run* tooling is DEFERRED (gated on
#318's rip-out).** The split matters: a hook unit test is a pure `bun test` with
mocked deps and needs no harness, so the scaffold generates it (D4). What's
deferred is a *tool that drives a real deploy* through `@celilo/e2e` — #318 is
actively rebuilding those internals (open operator questions: container caching
Q3, image hosting Q4). The scaffold emits a skipped cele2e **stub** as the
placeholder. When the consumer surface stabilizes, the run tool wraps only the
*durable* contract (`bun add @celilo/e2e`, the `network()` harness, `cele2e run
--local <path>` per S3's no-filesystem-sniffing rule, Path A "deploy the real
module") and reuses `mcp-server`'s existing run tools — not reimplemented here.

**D6 — Everything wraps an existing callable surface.** `validate_manifest` shells
the installed `celilo module check`; capability/hook data comes from
`@celilo/capabilities` (published) and the shipped docs. No backend imports.

**D7 — A strong `instructions` blob** teaches the authoring workflow up front
(scaffold → integrate capability → hooks → validate), and states the load-bearing
rules (no backend imports, no hand-built SSH, sizing is infra state, kebab-case).

## Scope — v1 (authoring)

### Tools

| tool | does | wraps |
|---|---|---|
| `list_capabilities` | names + contract versions + one-line each | `KNOWN_CAPABILITY_NAMES` + `CAPABILITY_CONTRACT_VERSIONS` |
| `describe_capability({name})` | raw `.ts` contract + version + provider module(s) + usage note | the capability's `.ts` in `@celilo/capabilities` + `CELILO_CORE_MODULES` map |
| `list_hooks` | the lifecycle hooks + one-line each | the V1 hook contract |
| `describe_hook({name})` | a hook's inputs/outputs + the `HookContext` shape | the V1 hook contract + `@celilo/capabilities` types |
| `validate_manifest({path})` | structured pass/fail with errors | `celilo module check <path>` (subprocess) |
| `scaffold_module({id, provides?, requires?, zone?, ...})` | writes a capability-wired, **tested** module skeleton (testable hooks + a unit test each + a cele2e e2e stub) | new logic (the one real gap — no `celilo module new` exists) |

### Resources

- `guide://module-development`, `guide://primitives`, `guide://subsystems`,
  `guide://core-modules`, `guide://glossary` — the shipped docs.
- `schema://manifest` — the generated `module-manifest.schema.json`.
- `capability://<name>` — one per capability: its raw `.ts` contract.
- `hooks://contract` — the hook lifecycle contract.

*(Exact on-disk sources — which package ships each doc — are pinned in
`packages/mcp-dev-server/src/resources.ts`; a resource that can't be resolved is
omitted from `resources/list` rather than erroring.)*

## Implementation plan

- **Phase 1 (this PR) — authoring server.** `packages/mcp-dev-server`: transport
  (`index.ts`), tools (`tools.ts`), resources (`resources.ts`), scaffolder
  (`scaffold.ts`), README, unit tests. `private`, workspace-only, run via
  `bun`/the `bin`. Registered in a client's `.mcp.json`.
- **Phase 2 (deferred, gated on #318) — testing tools.** `run_module_test` etc.
  over the stabilized `@celilo/e2e` consumer surface, reusing `mcp-server`'s run
  tools. Not started until the rip-out lands.

## Testing strategy

- Unit tests (`bun test`) per tool: `list_capabilities` returns the known set;
  `describe_capability` returns real contract text; `validate_manifest` maps a
  known-good and a known-bad fixture manifest correctly; `scaffold_module`
  produces a directory that then **passes `validate_manifest`** (round-trip).
- `tsc --noEmit` + `biome check` clean.
- Manual smoke: drive the server over stdio with a scripted `initialize` →
  `tools/list` → `resources/list` → a `tools/call`, asserting well-formed JSON-RPC.

## Critical files

- New: `packages/mcp-dev-server/**`
- Reference (copied pattern): `packages/mcp-server/{src/index.ts,bin,package.json,tsconfig.json}`
- Sources wrapped: `packages/capabilities/src/{capability-registry,capability-contract}.ts`,
  the capability `.ts` interfaces, `apps/celilo/src/manifest/contracts/v1.ts`,
  `apps/celilo/src/services/module-validator/**` (via `celilo module check`).
- Docs served: `apps/celilo/{MODULE_PRIMITIVES,CELILO_SUBSYSTEMS,CELILO_CORE_MODULES}.md`,
  `GLOSSARY.md`, `apps/celilo/schemas/module-manifest.schema.json`.

## Open questions (for review)

1. **Doc delivery in a true consumer install.** The guide resources live in the
   monorepo; `MODULE_PRIMITIVES.md` etc. ship inside `@celilo/cli`'s `files[]`, so
   a consumer with `@celilo/cli` installed can be served them from
   `node_modules/@celilo/cli/...`. Confirm that's the intended delivery vs.
   bundling copies into `mcp-dev-server`. *(v1 reads from the installed
   `@celilo/cli`; falls back to omitting the resource if absent.)*
2. **Publish or stay private?** `mcp-server` is `private`. A *consumer*-facing
   authoring server arguably wants to be published so byoi developers can install
   it — but that can follow once the surface settles. v1 is `private`.
3. **Scaffold depth** — v1 emits capability-wired stubs; how much example hook
   body (e.g. a worked `probe`/`applyRenderedConfig` call) vs. bare TODO?
