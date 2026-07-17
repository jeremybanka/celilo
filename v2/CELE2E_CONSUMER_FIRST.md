# `cele2e` is a Consumer Tool

## Status

**Draft — for operator review.** 2026-07-16.

**Absorbs and REPLACES two predecessors — both deleted in the same commit**, so
no stale copy survives to confuse a future reader:
- `v2/NPM_CONSUMER_E2E_PATH.md` (2026-07-03, bead `ce-qwz`) — decisions **1A**,
  **2B**, **3**. All shipped (`ce-w8v`, `ce-i2i`, `ce-fo6`, `ce-5qp`, `ce-1pe`
  closed). Carried forward intact below, not reopened.
- `v2/MODULES_SHIP_E2E_FIXTURES.md` (2026-05-12, rewritten 05-13) — settled
  decisions **S1–S7** and the full Path A/B analysis are reproduced below.

Deleting rather than banner-ing them is deliberate. A doc nobody deletes is a doc
someone eventually reads cold as current — the documentation equivalent of the
`??` fallback this codebase forbids (Rule 3.9). Their content lives here now.

Cross-references, not consolidated (different subjects): [[v2/PUBLILO_CLI.md]]
decision 1 (the `cele2e build-infra` → `celilo publish e2e` rename),
[[v2/NPM_CACHE_NODE.md]] Phase 3.1 (`ce-z1b` — the real private registry that
eventually replaces the registry sim).

## The reframe

Operator, 2026-07-16 — the observation this document is built on:

> When we run `cele2e` there are two use-cases (but really one):
>
> 1. A "customer" is using `@celilo/e2e` in a piece of software that THEY are
>    developing in order to work with the celilo deployment system (byoi being a
>    poster-child for this). They want to run e2e tests for their own module.
> 2. celilo is running e2e tests against itself. Since the source-code already HAS
>    everything it needs, it is a very distinct use-case and doesn't really need a
>    fully independent `cele2e` executable. e2e tests can just be run from a
>    `package.json` script or something. So this is minor.

**Thesis: the shipped `@celilo/e2e` should have ZERO monorepo awareness.**

Not *better* monorepo detection — **no** monorepo detection. The published package
serves use-case 1 only. Use-case 2 is celilo's own dev loop, and a monorepo does
not need a published binary to test itself: it has the source, and a
`package.json` script can pass whatever paths it wants explicitly.

Today the package tries to be both, and decides which it is by **sniffing the
filesystem at runtime**. That sniff is the bug generator.

## Why the current design fails — the 2026-07-16 incident

An operator ran `cele2e build-infra` from an unrelated repo and got a raw ENOENT
stack trace pointing into `~/.bun/install/global/node_modules/apps/celilo/package.json`.

Cause: a **stray empty directory**, `~/.bun/install/global/node_modules/modules`,
left over from a botched `bun add -g` months earlier. That single empty directory:

1. Made `findMonorepoRoot` (`build.ts:32`) return the global `node_modules` as "the
   celilo monorepo root".
2. Therefore made `repoRoot` truthy at `build.ts:94`.
3. Therefore **skipped `stageFromPublic()`** (`build.ts:95-101`) — the
   monorepo-free consumer path that `ce-i2i` had already correctly shipped.
4. Therefore took the workspace-pack path inside a consumer install, reaching
   `pack-celilo-packages.ts`, whose `REPO_ROOT = join(import.meta.dir,'..','..','..')`
   resolves to `node_modules/` → ENOENT.

**The capability was not missing. The detection was wrong.** `stageFromPublic()`
was present and correct in the very 0.9.0 install that crashed.

And the indictment is written in the codebase's own comment —
`docker-compose-generator.ts:30`:

```
 * `import.meta.dir` is `<pkgDir>/src/`, so `../../../modules` from there
 * is `<repo>/modules` in the monorepo and `<consumer>/node_modules/modules`
 * (nonexistent) in a consumer install.
```

The shipped package **depends on `node_modules/modules` not existing**. That is not
an assumption a library is entitled to make about a user's `node_modules`. The same
stray directory would have false-positived `getRegistryVolumes()` too — mounting
`../../modules:/modules:ro` instead of `./netapps:/uploads:ro`. One empty directory,
two independent detectors fooled.


This is precisely what **S3** (below) predicted, settled 2026-05-13:


> S3. Monorepo dev mode is opt-in via flag, not implicit detection. … **No
> `import.meta.dir`-based environment guessing.** Behavior is the same in monorepo
> and consumer; the only difference is whether `--local` is passed.

S3 was settled on 2026-05-13 and never implemented. The incident is S3's I-told-you-so.

## Audit — monorepo dependence in the shipped package

Verified against `origin/main` @ `0679be9b` (0.9.2).

### Five independent "where is the repo root?" derivations

| # | Site | Probe | Verdict |
|---|------|-------|---------|
| 1 | `build.ts:29` `findMonorepoRoot` | any ancestor with `modules/` | ✂️ rip |
| 2 | `index.ts:73` `resolveSuiteRoot` | any ancestor with `modules/` — **duplicate of #1** | ✂️ rip |
| 3 | `docker-compose-generator.ts:33` `getRegistryVolumes` | `import.meta.dir/../../../modules` | ✂️ rip |
| 4 | `pack-celilo-packages.ts:37` `REPO_ROOT` | `import.meta.dir/../../..` | ✂️ rip (whole file leaves) |
| 5 | `container-manager.ts:~40` `findCeliloRoot` | **env override → `apps/celilo/` marker → undefined** | ✅ **keep — this is the good pattern** |

Four of the five disagree with each other. Only #5 is defensible, and it already
does the right thing:

```
 * 1. CELILO_E2E_INFRA_ROOT env var — explicit path (dev) or empty string
 *    (force published mode). Empty string means "do not mount source".
 * 2. Walk up from the package directory looking for apps/celilo/.
 * 3. undefined — falls back to the baked-in npm package inside Docker.
```

Explicit override first, a marker that actually identifies celilo (`apps/celilo/`,
not the generic word `modules`), and a graceful fallback. **The package already
contains the correct pattern.** Four other places reinvented it worse.

### Monorepo-only code that ships to customers

`package.json › files[]` publishes `scripts/`, which contains:

- **`scripts/pack-celilo-packages.ts`** — packs `@celilo/*` from workspace source.
  Meaningless without a monorepo. Ships anyway; its presence is what makes
  `existsSync(packScript)` a useless guard.
- **`scripts/stage-apt-repo.ts`** — reads `<repoRoot>/packaging`, derives versions
  from `apps/celilo/package.json`. Meaningless without a monorepo. Ships anyway.

Plus, inside `build.ts`, monorepo-only behavior reachable only via a bad probe:

- `discoverModuleDirs()` (`:42`) — `<repoRoot>/modules`
- website build (`:103`) — `<repoRoot>/modules/celilo-website/site`, runs `bun install`
  + `bun run build` (an astro build) in the user's tree
- `packageNetapp()` (`:380-382`) — shells out to `<repoRoot>/celilo` or
  `<repoRoot>/apps/celilo/src/cli/index.ts`
- `stageAptRepo(repoRoot, pkgDir)` — `<repoRoot>/packaging`

**A customer's install currently carries celilo's build tooling and, given the
wrong directory name, will try to run it against their tree.**

## Settled decisions (S1–S7)

Absorbed verbatim in substance from `MODULES_SHIP_E2E_FIXTURES.md` (settled
2026-05-13). These do not need re-litigating.

**S1. `@celilo/e2e` owns "the simulated internet," nothing else.** It retains
topology generation, the networks (DNS hierarchy, public/private boundary,
firewalls), the generic third-party simulators (Pebble for ACME, apt-cache, the
SSH-target stub, the management container). Everything that is "the e2e variant of
celilo-website" goes away — that behavior belongs to celilo-website itself.

**S2. Modules fetched from celilo.computer at test setup time.** No bundling them
in the tarball. Eliminates four of the five npm-consumer bug variants from
2026-05-12 by removing the bundling pipeline entirely.

**S3. Monorepo dev mode is opt-in via flag, not implicit detection.** `--local
<path>` overrides fetch-from-registry during local iteration. **No
`import.meta.dir`-based environment guessing.** Behavior is identical in monorepo
and consumer; the only difference is whether `--local` is passed. *This document's
organizing principle — see "Why the current design fails" above for what ignoring
it cost.*

**S4. Seed/test data uses the existing backup-restore mechanism.** A module needing
test-time data ships a "seed backup" — same format, same restore hook as
production. No new fixture/seed-data concept; the seed is an opaque blob the module
restores via its own logic.

**S5. Module trust extends to fixture trust.** A module's authority to deploy on
your network is the same authority it has in your simulator. No separate
"first-party blessed" vs "third-party untrusted" tier.

**S6. Network membership comes from the module's existing manifest.** Modules
already declare `requires.system.zone`; the harness reads that. No fixture-specific
re-declaration.

**S7. The harness allocates IPs, never the module.** Assigned from each zone's
subnet. Avoids the obvious conflicts.

## Path A vs Path B — the full analysis (absorbed)

### Path A — deploy the real module + restore seed backup

Test says "I want module X in zone Y." cele2e fetches X's `.netapp`, provisions a
target container in zone Y, runs X's normal Ansible install, restores X's seed
backup if any, and the test proceeds against the deployed instance.

**Pros:** closest fidelity to production — the thing the operator deploys IS the
thing tested, no drift opportunity. No parallel evolution: one Ansible role, one
install path, one set of capability declarations. Idiomatic — the author writes a
module, not a module-plus-a-sim. The simulator is honest: what gets tested is what
gets shipped.

**Cons:** slow — every run pays install cost (celilo-website does an astro build;
celilo-registry compiles bun binaries), minutes per fixture. Network-sensitive — if
the install reaches outside the simulator, it fails inside the simulated internet;
every such dependency must be pre-cached or simulated. The test environment becomes
an implicit contract: modules must install cleanly in constrained Docker.
Bake-step semantics: every fixture becomes a baked image, multiplying the bake
step's complexity.

### Path B — module ships a pre-built test container

Author writes a `module test --bake-image` action producing a Docker OCI image of
the module in a known-good state; cele2e pulls it on demand.

**Pros:** fast — setup is an image pull; heavy build cost moves to the publisher's
CI, once per release. Self-contained — the author controls the container's
contents. Familiar shape — it is what the bundled Dockerfiles do today, relocated.

**Cons:** **parallel evolution returns** — the test image is a separate artifact
from the production deploy; the author must rebuild + republish when production
code changes. That is precisely the bug class this effort exists to eliminate,
moved from `packages/e2e/docker/` into `modules/<name>/`. Image hosting is
unresolved (Q4). Drift surface inside the image: "author can put whatever they want
in it" is exactly the freedom that lets prod and test diverge. Inspection is
harder — Path A's installed container has the module's normal filesystem layout; a
Path B image is whatever was committed.

### Resolution — hybrid, reached by *whose module it is*

The consumer framing settles this without the benchmarking Phase 3 called for.

**For use-case 1, the customer's module is the thing under test.** They will not
pre-bake an OCI image of the module they are actively editing — the edit-test loop
would run through a publish step every iteration. **Path A is the only coherent
answer for the module under test.**

That leaves Path B as a question only about **celilo's first-party fixture
modules** — the slow-install ones (`celilo-website`, `celilo-registry`). And under
D1, "pull a pre-baked image" is *more* consumer-friendly than "build astro in the
consumer's tree," so B's appeal survives exactly where the original doc predicted.

**Decision: Path A for the module under test; per-module opt-in Path B for
first-party fixtures whose install cost is prohibitive.** This is the original
"Hybrid," reached by a different route — the split falls out of whose module it is,
not of install-time measurement. Its acknowledged cost stands: cele2e supports two
fixture paths.

### Q2 — does a module need an `e2e/` directory? → **No, by default**

The original doc noted the answer "probably depends on Path A vs B." Under the
resolution above most modules are Path A with nothing test-environment-specific to
declare: seed data → `modules/<name>/seed/`, smoke tests → `modules/<name>/tests/`,
zone → `manifest.yml:requires.system.zone`. All already have homes.

The genuine test-environment-only concerns (Pebble CA override, mock-mode flags,
simulator-tuned timeouts, and a Path-B OCI ref) are real but few. When a module
needs them, they belong in an `e2e:` block inside `manifest.yml`, on equal footing
with `requires:`/`provides:` — same content, one less directory. **A dedicated
`e2e/` directory pays rent only for Path-B modules; add it if and when one exists.**

### Q3 — caching installed containers → **OPEN, and now more important**

Unresolved and deliberately so. Path A's install cost lands on the **customer's
edit-test loop**, which is the loop that must stay fast — so caching matters more
under this framing than under the original.

The shape: after installing X once, `docker commit` the container, tag
`celilo-e2e-cache/<X>@<version>+<seed-hash>`; a later test with matching version +
seed-hash skips reinstall.

**For:** huge rerun speedup; solves Path A's largest weakness; makes A competitive
with B after first run. **Against:** cache invalidation is the second hard problem
in computer science, and a silent stale-cache is the worst class of
test-environment bug ("passes locally, fails after cache clear"); disk usage (full
image per module); pollution from modules you no longer test; new harness surface
(cache dir, GC, eviction, `cele2e cache clear`).

**Deferring** is viable — install fresh each run, let slow modules opt into Path B,
and keep the pressure on module authors to keep installs fast (a good thing on its
own). But that trades operator pain for design simplicity, and the pain lands on
customers.

**Needs a decision. Recommend deferring the cache until a real Path-A migration
produces a measured number**, per the original doc's instinct that observation
beats speculation. Nothing else here is gated on it.

### Q4 — if Path B, where do OCI images live? → **OPEN, and only live if B is used**

Options, unchanged: celilo.computer as an OCI registry (same auth/trust chain;
operator reservation — feels like scope expansion for the registry server);
DockerHub (cheapest, external dependency); operator-hosted Harbor (another module
to run); or inside the `.netapp` itself (`docker load` on extract — hacky, but
reuses the existing storage path).

**Not a live question until a first-party fixture actually opts into Path B.** Do
not design it before then.

## Decisions carried forward (not reopened)

From `NPM_CONSUMER_E2E_PATH.md` (absorbed) — decided, shipped, still right:

- **1A** — the monorepo-free consumer path is first-class and CI-tested. This
  document strengthens 1A: it becomes the *only* shipped path.
- **2B** — netapps fetched from the public registry at build-infra; no bundling.
- **3** — all sim-content caches follow the same rule: fetch from public sources at
  build-infra, keep the test run hermetic.

From `MODULES_SHIP_E2E_FIXTURES.md` (absorbed) — S1–S7 stand, reproduced in
full under "Settled decisions (S1–S7)" below. **S3 is promoted from "settled but
unimplemented" to the organizing principle of this document.**

## Proposed decisions (new — for review)

**D1. The published `@celilo/e2e` contains no monorepo code and no monorepo
detection.** Consumer behavior is the only behavior. Nothing to detect, so nothing
to detect *wrongly*. Whole classes of bug (`ce-dbc`) become unrepresentable.


**D2. Monorepo dev inputs arrive by explicit injection, never discovery.** Where
celilo's own dev loop needs to override a public source, it passes a path or a URL
in — `--local <path>`, `CELILO_E2E_INFRA_ROOT`, `CELILO_E2E_NPM_REGISTRY`
(the last two already exist and work). Consumers never set them; celilo's
`package.json` scripts always do. Same code path both ways.


**D3. Monorepo-only tooling moves out of the package.**
`pack-celilo-packages.ts` and `stage-apt-repo.ts` become monorepo dev scripts under
`scripts/` at the repo root (or `packages/e2e-devtools/`, private). They are removed
from `files[]`. They stop being customer-visible.


**D4. Use-case 2 stops pretending to be use-case 1.** celilo testing itself runs
from `package.json` scripts against workspace source, passing explicit paths. It
does not go through the published binary's discovery logic, because there isn't
any. This is the operator's "so this is minor" point taken literally.


**D5. One root-resolver, and it is `findCeliloRoot`'s shape.** For whatever
residual need survives D1–D4, there is exactly one resolver: explicit env/flag →
`apps/celilo/` marker → undefined. Delete the other four. Per Rule 3.9, delete the
old names outright — no `??` fallbacks — and let `tsc` enumerate the callers.


## Rip-out plan

Ordered so each phase is independently shippable and leaves the tree green.

**Phase 0 — stop the bleeding (small, do now regardless of the rest).**
`ce-dbc` + `ce-dae`. Point `findMonorepoRoot` at `apps/celilo/package.json` instead
of `modules/`; delete `pack-celilo-packages.ts`'s `import.meta.dir` REPO_ROOT and
take the root from its caller. This is the cheap correct interim under every future
below. **It does not require any of the design work to be settled.**

**Phase 1 — unship the dev tooling (D3).**
Remove `scripts/` from `files[]`; relocate `pack-celilo-packages.ts` and
`stage-apt-repo.ts` to monorepo-private locations; fix the two in-repo callers
(`build.ts`, `apps/celilo/src/cli/commands/publish/workspace.ts:432`). Customer
tarball shrinks; `existsSync(packScript)` guards disappear because the file is gone.

**Phase 2 — collapse the resolvers (D5).**
Delete `findMonorepoRoot` (`build.ts:29`), `resolveSuiteRoot` (`index.ts:73`), and
`getRegistryVolumes`' `import.meta.dir` sniff (`docker-compose-generator.ts:33`).
Route survivors through one explicit-first resolver. `getRegistryVolumes` becomes
"always `./netapps:/uploads:ro`; the monorepo passes its modules dir explicitly."

**Phase 3 — delete the monorepo branches in `build.ts` (D1/D2/D4).**
With Phases 1–2 landed, `stageSimulatorInputs` reduces to `stageFromPublic`. The
website build, `packageNetapp`'s CLI shell-out, `discoverModuleDirs`, and
`stageAptRepo` either move to the monorepo dev script or take an explicit path.

**Phase 4 — celilo's own dev loop (D4).**
Wire `package.json` scripts that pass explicit paths/registries. Verify celilo can
still test itself with a package that knows nothing about monorepos.

**Gate (already exists, currently RED).** `ce-1pe`'s `npm-consumer-smoke` is the
recurrence gate for all of the above: clean dir, `bun add` published `@celilo/e2e`,
run one smoke test. **It is failing right now** (runs 617/620/624 — `ce-nwn` P1,
`ce-bfk`; diagnosis blocked by `ce-wbs`'s Forgejo log 404 wall). No phase here
should be called done while that job is red — it is the only thing that proves the
consumer path works, and today demonstrates what happens when it is red and unread.

## Q1 (Path A vs Path B), re-framed

The central open question inherited from `MODULES_SHIP_E2E_FIXTURES.md` was: deploy the real
module and restore a seed backup (**A**), or have modules ship pre-built OCI test
images (**B**)?

The consumer framing narrows it. **For use-case 1, the customer's module is the
thing under test.** They are not going to pre-bake an OCI image of their own
module in order to test the module they are actively editing — the edit-test loop
would run through a publish step. Path A is the only coherent answer for the
customer's *own* module.

That leaves Path B as a question only about **celilo's first-party fixture
modules** (`celilo-website`, `celilo-registry` — the slow-install ones). And under
D1, "cele2e pulls a pre-baked image from somewhere" is *more* consumer-friendly
than "cele2e builds astro in your tree," so B's appeal survives specifically where
the doc predicted (hybrid, opt-in per module).

**Re-framed Q1: Path A for the module under test; per-module opt-in Path B for
first-party fixtures whose install cost is prohibitive.** That is the doc's
"Hybrid" option, but reached by a different route — the split falls out of
*whose module it is*, not of install-time benchmarking. **Q4** (where OCI images
live) becomes live only if a first-party fixture actually opts in.

**Q2** (does a module need an `e2e/` directory?) largely dissolves: the doc noted
the answer "probably depends on Path A vs B," and under this framing most modules
are Path A with nothing e2e-specific to declare.

**Q3** (caching installed containers) remains open and is now *more* important —
Path A's install cost lands on the customer's edit-test loop, which is the loop
that must stay fast.

**Still open, genuinely:** Q3's caching design; whether any first-party fixture
actually needs B; Q4 if so.

## Resolved (were open questions)

**R1. Does use-case 2 need `cele2e` at all? → NO. And it already doesn't use it.**

Settled by evidence rather than preference. `.forgejo/workflows/cele2e-nightly.yml:58`:

```yaml
run: mise exec -- packages/e2e/bin/cele2e build-infra
```

celilo's own CI invokes the **in-repo path**, never a global install. `bin/cele2e`
is a four-line bash wrapper that `exec bun "$PKG_DIR/src/cli/index.ts" "$@"` — so
running it from the checkout already *is* "run the harness from source." The root
`package.json` has no e2e script at all.

So use-case 2 needs the **harness**, invoked from source — which is what it does
today. It does not need, and does not use, a globally-installed `cele2e`. **The
published binary is purely a customer artifact.** The only thing making that
in-repo invocation monorepo-*aware* is the discovery logic inside it, which D1/D2
replace with explicit injection. Phase 4 is therefore the smaller version: wire the
explicit flags into the CI invocation and the root `package.json`; nothing needs
building to replace a global command, because none was in use.

**One deliberate exception, and it proves the rule:** `npm-consumer-smoke` DOES
install the published package into a clean dir. That is use-case *1* being tested,
not use-case 2 — the gate exists precisely to exercise the customer artifact as a
customer would. It stays.

**R2. Is `ce-z1b` (NPM_CACHE_NODE 3.1) the endgame for the registry sim? → YES.**
Confirmed by the operator, 2026-07-16. Stated under "Three demolitions" below
rather than buried here, because it is load-bearing for sizing every fix on this
surface.

**R3. Phase 0 now, or wait? → NOW.** A handful of lines, correct under every future
described here, and it is the live crash. Not gated on any decision in this doc.

## Three demolitions — read this before sizing any fix here

Three independent efforts converge on this exact code and **all three remove parts
of it**. Size any work here against that, or it is a cathedral in a condemned
building.

1. **`ce-z1b` / [[v2/NPM_CACHE_NODE.md]] Phase 3.1 — the private fleet registry.**
   Confirmed as the intended endgame. Once the real `npm-cache-node` serves
   `@celilo/*` (`PUT /<pkg>`, local-origin storage, serve-local-before-upstream),
   it does for real what the sim fakes. `Dockerfile.npm-registry-sim` and
   `packages/e2e/npm-registry-server/` become redundant — the latter's own header
   admits it "mirrors `packages/registry-server/`'s shape but is a separate
   program," a known parallel-evolution liability. **P1 epic; outranks the cleanup
   beads; was not filed as an e2e fix even though it is one.**
2. **Path A (this document) deletes the packer.** `pack-celilo-packages.ts` and the
   ~12 per-module `-sim` Dockerfiles go away as fixtures become real modules.
3. **[[v2/PUBLILO_CLI.md]] decision 1 renames the command.** `cele2e build-infra` →
   `celilo publish e2e`. The command this surface lives on is relocating.

**Sizing rule:** fix what is cheap and correct under all three futures (Phase 0,
D5's single resolver, unshipping the dev tooling). Do **not** invest in elaborate
staging machinery for a simulator scheduled for demolition. If an implementer finds
themselves designing a `--published` staging pipeline, stop and re-read this.

## Open questions for the operator

None blocking. Two deferred design questions remain, both scoped, neither gating
the rip-out: **Q3** (caching installed containers — recommend deferring until a
real Path-A migration produces a measured number) and **Q4** (OCI image hosting —
not live until a first-party fixture opts into Path B).

## Critical files

**Rip:** `packages/e2e/scripts/pack-celilo-packages.ts`,
`packages/e2e/scripts/stage-apt-repo.ts`, `build.ts:29-45` (`findMonorepoRoot`,
`discoverModuleDirs`), `index.ts:68-79` (`resolveSuiteRoot`),
`docker-compose-generator.ts:28-36` (`getRegistryVolumes`' sniff).

**Keep / model on:** `container-manager.ts` (`findCeliloRoot` — env override,
`apps/celilo/` marker, graceful fallback), `build.ts:202` (`stageFromPublic`).

**Modify:** `packages/e2e/package.json` (`files[]`),
`apps/celilo/src/cli/commands/publish/workspace.ts:432` (packer caller),
`build.ts:86-160` (`stageSimulatorInputs`).

**Reference:** [[v2/PUBLILO_CLI.md]] (decision 1 — the command rename),
[[v2/NPM_CACHE_NODE.md]] (Phase 3.1 / `ce-z1b` — the real registry).
The two absorbed predecessors are deleted; `git log` has them if archaeology is
ever needed.
