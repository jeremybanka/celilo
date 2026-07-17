# Supported npm-consumer path for `@celilo/e2e`

> **⚠️ Superseded (2026-07-16) by [[v2/CELE2E_CONSUMER_FIRST.md]].** Its decisions
> 1A / 2B / 3 are DECIDED AND SHIPPED and are carried forward intact — not
> reopened. Kept as the decision record for those.

**Bead:** ce-qwz · **Status:** decisions designer-approved; beads rescoped (ce-w8v, ce-i2i) + CI gate filed (ce-1pe) · **Date:** 2026-07-03

## Context

byoi's polecat `guzzle` landed celilo's e2e suite as an external consumer — a
repo with **no celilo monorepo on the machine** that does `bun add @celilo/e2e`
and runs `cele2e run <test>`. It filed 6 beads doing so. Two are P1
(ce-i2i self-contained tarball, ce-fo6 published-mode management image) and both
implicitly assume celilo *owns* this consumer path.

Whether celilo commits to that path is a **product decision**, not engineering
triage — it defines a support surface and a testing obligation. This doc makes
the commitment explicit before the packaging work is slung, and resolves the one
open engineering trade-off (netapps distribution) so the packaging beads don't
do redundant work.

## What is already true today

### The consumer path is half-built, not greenfield

The code already commits to a monorepo-free consumer in several places:

- `docker-compose-generator.ts › getRegistryVolumes()` detects monorepo-vs-consumer
  via `existsSync(<repo>/modules)`. In the monorepo it binds `../../modules`; in a
  consumer install it binds `./netapps:/uploads:ro`.
- `registry-bundle.ts` establishes a publish-time bundling pattern (a gitignored
  copy of a build input, canonical source in the monorepo) — the registry-server
  source ships this way today.
- `celilo publish` even *builds* the module netapps into `packages/e2e/netapps/`
  at publish time (`rebuildE2eNetapps`, excluding `archive` and the 76 MB
  `celilo-registry`). But `package.json › files[]` **omits `netapps/`**, so the
  built payload never ships. Wiring present, payload absent.

### The e2e suite runs a *simulated* internet

The e2e suite stands up fake versions of the real internet's hosts inside Docker,
and several staging dirs are the content those fakes serve. This is why "just use
the real registry" isn't the whole answer — inside a test, nothing may reach the
real internet (the hermeticity rules in CLAUDE.md).

| Staging dir | Baked into | Simulated host it feeds | Serves |
|-------------|-----------|--------------------------|--------|
| `netapps/` (mounted `/uploads`) | the `registry` sim container | the simulated celilo registry | `.netapp` files, so `celilo module import namecheap` resolves inside a test |
| `.npm-registry-cache/` | `Dockerfile.npm-registry-sim` → `/var/lib/npm` | the simulated npm registry (`npm-registry.lab`) | `@celilo/*` tarballs, so `install.sh`'s `bun add -g @celilo/cli` works in-sim |
| `.celilo-website-cache/` | `Dockerfile.celilo-website-sim` → `/usr/share/caddy/site` | the simulated `celilo.computer` | the static site incl. `install.sh` |
| `.apt-repo-cache/pool` | `Dockerfile.apt-repo-sim` | the simulated `apt.celilo.computer` | `.deb`s (only `bootstrap-apt` tests need real ones) |

So `celilo module import namecheap` in a test hits the **simulated** registry, not
`celilo.computer`. That sim registry needs local `.netapp` content to serve —
which is the whole of Decision 2.

### The real module registry is public and already receives every module

`celilo publish` Phase 4 runs `celilo module publish`, which pushes every module to
`https://celilo.computer/registry` (`DEFAULT_REGISTRY` in `registry/client.ts`).
That host **is publicly reachable** (earlier reachability trouble was a transient
DNS issue, not an architectural gap). The registry stores the raw `.netapp` blob
and serves it back byte-for-byte on `download()`.

**Verified equivalence:** both `celilo package` (what `rebuildE2eNetapps` calls)
and `celilo module publish` build the `.netapp` through the identical
`buildModule()`. The published artifact differs only by one *additive* embedded
JSON (release metadata: revision/timestamp) that `module import` ignores. So a
`.netapp` fetched from the registry is a superset of — and functionally identical
to — one bundled locally. **Fetching from the registry needs no conversion step.**

## Decision 1 — Support commitment  →  **1A (first-class, CI-tested)**

Do we support a monorepo-free npm consumer as a first-class, tested path, or is
published mode best-effort?

### Option 1A — First-class, CI-tested  ✅ CHOSEN

Add one CI job: from a clean directory with no monorepo, `bun add` the *published*
(or freshly-packed) `@celilo/e2e`, then `cele2e run <one-smoke-test>`. The consumer
path becomes a product surface; a regression fails CI.

- **Pro:** The path cannot silently rot. byoi is the existence proof that it *did*
  rot — it broke and nobody noticed, because nothing exercised it.
- **Pro:** Marginal cost is low — the packaging work (Decision 2 + ce-fo6) happens
  anyway; this only runs it the way a consumer would.
- **Pro:** Gives ce-i2i / ce-fo6 / ce-w8v / ce-5qp a concrete, checkable Definition
  of Done — the CI job is their recurrence gate.
- **Con:** One more CI job to keep green; it packs + builds shared infra from a
  clean dir, so it is not free wall-clock. **Mitigation:** single smoke test (not
  the full suite), triggered on release/tag or on changes under `packages/e2e/**`
  + publish tooling, not every PR.

### Option 1B — Best-effort, untested (rejected)

Ship the self-contained tarball but make no CI guarantee. Cheapest now, but the
path rots again the moment a monorepo assumption creeps back in — exactly the
failure that generated these 6 beads. ce-24n (MCP server e2e orchestration) would
build on an unguaranteed foundation.

## Decision 2 — Netapps distribution  →  **2B (fetch from the public registry)**

The simulated celilo registry needs `.netapp` content to serve. Two beads proposed
mutually-exclusive ways to get it to a monorepo-free consumer; **doing both is
wasted work.**

### Option 2B — Fetch from the public registry at build-infra time (ce-w8v)  ✅ CHOSEN

`@celilo/e2e`'s staging step fetches the module netapps from
`https://celilo.computer/registry` and populates the local `./netapps` dir that
`getRegistryVolumes()` already binds into the sim registry. This is the same shape
as how `.npm-registry-cache` is already staged from npm: fetch at **build-infra**
time (network is available and expected then), then the **test run** stays fully
hermetic against the pre-populated sim.

**No version-pinning.** Module compatibility is governed by the **capability
system** — modules declare `provides`/`requires` capabilities, and
`validateCapabilityAccess` (called at import time, `module/import.ts:609`) plus the
capability-version machinery enforce it when a module is imported. Staging fetches
current modules; if a fetched module is capability-incompatible with the deployed
CLI, that surfaces as a capability error at import — the actionable failure ce-5qp
wants — rather than being pre-empted by a brittle module-version lockfile.

- **Pro:** Single source of truth — the registry. No `.netapp` duplicated into the
  e2e tarball; no `rebuildE2eNetapps` / `files[]` bundling to maintain.
- **Pro:** Lean tarball (no ~10 MB of module binaries).
- **Pro:** The fetch host and publish pipeline **already exist** — this is staging
  code, not new infrastructure.
- **Pro:** Compatibility handled at the correct layer (capabilities), consistent
  with how celilo already reasons about cross-module contracts.
- **Con:** `build-infra` needs the network to reach the registry (already true —
  build-infra pulls Docker images and stages `.npm-registry-cache` from npm). The
  hermetic *test run* is unaffected.
- **Con:** New staging code + a fetch/cache path to write and test (the substance
  of the rescoped ce-w8v).

### Option 2A — Bundle netapps in the tarball (ce-i2i) (rejected)

Ship the built netapps inside `@celilo/e2e` (add `netapps/` to `files[]`; the
`rebuildE2eNetapps` builder already exists). Nearly-built and skew-proof by
construction, but duplicates the registry as a second source of truth, grows the
tarball ~10 MB, and forces an `@celilo/e2e` republish on every standard-module
source change. Rejected in favor of the single-source-of-truth fetch model.

## Decision 3 — Sim-content caches follow the same fetch model  →  **fetch, not bundle**

The three cache dirs (`.npm-registry-cache/`, `.celilo-website-cache/`,
`.apt-repo-cache/pool`) are the same *class* of problem as netapps: content a
monorepo-free consumer has no local source for. The consistent answer is the same
as 2B — **fetch from the public source at build-infra time**, not bundle in the
tarball:

- `.npm-registry-cache/` — already effectively fetch-from-npm (`stage-e2e-caches`).
- `.celilo-website-cache/` — fetch the published static site from the public
  `celilo.computer` at build-infra.
- `.apt-repo-cache/pool` — fetch the `.deb`s from the public `apt.celilo.computer`
  at build-infra (only `bootstrap-apt` tests need real ones; may still be made
  optional/empty for the rest).

This unifies the whole consumer-content story under one rule — *populate the
simulators by fetching from the real public hosts at build-infra, keep the test
run hermetic* — instead of bundling some payloads and fetching others. It also
makes ce-i2i coherent with ce-w8v (same staging mechanism, different payloads).

## Sequencing

With 1A + 2B chosen, the packaging beads order behind this decision as:

| Order | Bead | P | Why here |
|-------|------|---|----------|
| 1 (parallel) | **ce-w8v** | P2→**P1** | The netapps path per 2B: `@celilo/e2e` staging fetches netapps from the public registry into `./netapps`. Now on the critical path for a green consumer run — bump to P1. |
| 1 (parallel) | **ce-i2i** | P1 | Self-contained tarball **minus netapps** (now owned by ce-w8v). Makes the sim-content caches fetch-from-public-source at build-infra (Decision 3): `.npm-registry-cache`, `.celilo-website-cache`, `.apt-repo-cache/pool`. |
| 1 (parallel) | **ce-fo6** | P1 | Published-mode management image. Independent; carries the ISS-0124 shim-fallback fix (currently only an uncommitted edit in the operator's dev checkout — must be landed). |
| 2 | **ce-5qp** | P2 | Harness↔CLI version-contract fail-fast — turns the "canceled" mystery into a <10 s actionable error. Complements 2B: the capability layer is the compatibility contract; ce-5qp makes a genuine mismatch fail loudly and fast. |
| gate | **ce-1pe** (CI job, 1A) | P1 | Recurrence gate for all of the above: clean-dir `bun add` + one smoke `cele2e run`. Depends on ce-w8v + ce-i2i + ce-fo6; add once they land. |

ce-24n (MCP server e2e orchestration) stays blocked on the consumer path and picks
up once it's green.

## Rescope actions (designer-approved)

- **ce-w8v** — becomes the **chosen netapps path**, rescoped *smaller* than filed:
  the fetch channel (`celilo.computer/registry`) and publish pipeline
  (`celilo module publish`) already exist. Scope collapses to "`@celilo/e2e`
  staging fetches module netapps from the registry at build-infra and populates
  `./netapps`; no version-pinning (capability system governs compatibility)."
  Bump P2→P1. Also fix the now-stale `getRegistryVolumes()` comment that claims
  netapps are "always present in the npm tarball."
- **ce-i2i** — **drop the netapps requirement** (moved to ce-w8v); remove the
  `rebuildE2eNetapps` publish hook + `netapps/`-in-`files[]` intent. Rescope its
  remaining cache requirements to **fetch-from-public-source at build-infra**
  (Decision 3), not bundle-in-tarball: `.npm-registry-cache` (npm),
  `.celilo-website-cache` (`celilo.computer`), `.apt-repo-cache/pool`
  (`apt.celilo.computer`).
- **ce-fo6 / ce-5qp** — unchanged in scope; sequenced per the table.

## Resolved decisions (was: open items)

1. **Caches follow the same fetch-vs-bundle philosophy — YES.** Captured as
   Decision 3: `.celilo-website-cache` and `.apt-repo-cache/pool` are fetched from
   the public hosts at build-infra, matching netapps (2B). One rule for all
   sim-content.
2. **1A CI trigger scope — release/tag + `packages/e2e/**` changes** (not every
   PR). This is the only real ongoing cost of first-class support.
