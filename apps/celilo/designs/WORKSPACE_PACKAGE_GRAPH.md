# Workspace Package Graph — one derived source of truth for the `@celilo/*` release set

**Status:** Implemented on branch `fix/workspace-package-graph` (2026-07-17) — pending review/merge (forge was down at implementation time)
**Author:** Claude (with @psbanka)
**Date:** 2026-07-16 (design), 2026-07-17 (implementation)
**Related:** #314, ISS-0103, ISS-0104, ISS-0047, ce-3rs, ce-1pe, ce-i2i, ce-77i.1, `FORGEJO_CI_PUBLISH.md`

---

## Implementation notes (2026-07-17)

Shipped all phases in one branch. Three design deviations, each forced by a fact
discovered during implementation:

1. **D3's premise was wrong — corrected.** The doc claimed `publish/helpers.ts`
   "runs in monorepo." It does **not**: `index.ts:84` statically imports the
   publish command and `apps/celilo` ships `src/` in `files[]`, so the command
   ships in the **consumer** `@celilo/cli`. Deriving `PACKAGES` at module-load
   (as D1's sketch implied) would run `readWorkspace()` against a consumer's
   non-monorepo install and throw *at import* — bricking every `celilo`
   invocation. Fix: `getPublishPackages()` is a **lazy function**, not a const,
   so the disk read happens only when a publish actually runs.

2. **`workspace-graph.ts` lives at repo-root `scripts/`, and `packages/e2e`'s
   vestigial `rootDir` was removed.** `packages/e2e/tsconfig.json` set
   `rootDir: "."` (with no build step and no `dist/` — dead config), which made a
   repo-root import fail `tsc` with TS6059. Removed the dead `rootDir`. Repo-root
   is the neutral home both `apps/celilo` and `packages/e2e` import (correct
   dependency direction; neither depends on the other's internals).

3. **Phase 0 (the 3-line stopgap) was skipped.** The forge was down so nothing
   could merge; the full derivation (which includes `@celilo/core` automatically)
   supersedes it. A cherry-pick remains trivial if an interim green is needed.

**Everything else shipped as designed**, plus the two review-comment asks:
the workflow-trigger-path staleness lint (Defect 3 comment) and changeset
named-package validation (changesets-section comment) are both implemented and
gated. The `@celilo/e2e` changeset `ignore` (open Q5) was removed — its reason
was **ISS-0047** (npm HTTP 413 on the oversized e2e tarball, back when only 4
packages were governed); e2e publishes fine now (`0.9.2` on npm), so the ignore
was obsolete drift. ⚠️ Confirm e2e's separate `chore(e2e): release` PR flow
won't conflict with changesets now versioning it.

**Verification:** `apps/celilo tsc`, `packages/e2e tsc`, biome all clean; 105
unit tests pass; the packer produces 6 tarballs (incl. `@celilo/core`) with cli
pinning `@celilo/core@^0.1.0` concretely; `bun run publish --dry-run` now surfaces
`@celilo/core`/`@celilo/visualizer` in the preflight (previously invisible).

Final file locations differ from "Critical Files" below: `workspace-graph.ts`,
`validate-changesets.ts` are at repo-root `scripts/`; the gate tests
(`workspace-graph`, `published-packages-in-sync`, `workflow-trigger-paths`,
`validate-changesets`) live in `packages/e2e/tests/`.

---

## Context

`npm-consumer-smoke` has been red on every run since run 617 (2026-07-12). The
proximate error, one second into the job:

```
▸ @celilo/cli@0.11.0  (apps/celilo)
  rewrote @celilo/capabilities: workspace:^ → ^0.6.0
  rewrote @celilo/cli-display: workspace:^ → ^0.1.9
  rewrote @celilo/event-bus: workspace:^ → ^0.1.8
error: Failed to resolve workspace version for "@celilo/core" in `dependencies`.
```

`@celilo/core` is a `workspace:^` dependency of `@celilo/cli`, but it is absent
from `PACKAGES_TO_PACK` in `packages/e2e/scripts/pack-celilo-packages.ts`. The
packer builds its name→version map *from that list*, so `@celilo/core` isn't in
the map; `rewriteWorkspacePins` silently skips it; `workspace:^` survives into
the `package.json` handed to `bun pm pack`; bun has no lockfile to resolve it
against and dies.

The two-line fix — add `@celilo/core` to two lists — makes the job green and
**leaves the trap fully armed for the next package.** This document is about the
system that produced the bug, not the bug.

### Why this is urgent beyond one red job

While investigating, three facts surfaced that are worse than the red CI:

1. **The publish driver is blind to three published packages.** All eight
   non-private workspace packages are live on npm, but `publish/helpers.ts`
   `PACKAGES` lists only five. `@celilo/core`, `@celilo/mcp`, and
   `@celilo/visualizer` were **published by hand** with `bun publish --access
   public`, bypassing every preflight gate (#314 documents this for core/mcp).
   A future fix to any of those three will be **silently skipped** by
   `bun run publish` — no error, no warning, just absent from the plan.

2. **npm's `@celilo/cli@0.11.0` and the repo's `@celilo/cli@0.11.0` are different
   packages.** The published tarball's deps are `capabilities`, `cli-display`,
   `event-bus` — no `core`. The repo's version depends on `core` and imports
   `command-registry` / `protocol` / `remote-client` from it. Same version
   string, different dependency graph. The stale-version preflight will catch
   this at the next release, but only by accident of the version already being
   on npm.

3. **The gate that exists to catch this never ran on the PR that broke it.**
   See "Defect 3" below.

---

## User's Vision

> "The fix is correcting the SYSTEM that PRODUCED this and not just twiddling
> some files around right now and re-releasing." — @psbanka

Crush this bug class forever: adding a new `@celilo/*` workspace package, or a
new dependency edge between two of them, must be **impossible to get wrong
silently**. Either it works, or something fails loudly at the moment of the
mistake — not four PRs later in an unrelated job.

---

## Evidence: how we got here

This is not a story of carelessness. Every individual commit was correct. The
failure is emergent — each fix added a *copy* of knowledge that already existed.

| Commit | Ticket | What it did | What it added |
|---|---|---|---|
| `36c10826` | — | install.sh end-to-end verification | **List #1** born (`PACKAGES_TO_PACK`) |
| `bad2bb23` | ISS-0103 | Stop trusting `bun.lock` to expand `workspace:^` — a cross-caret bump left the lock stale and pinned packed `cli` to an unresolvable `^0.3.0`. Rewrite pins ourselves from a name→version map. | The name→version map, **keyed on list #1** |
| `aa08f853` | ce-1pe | Monorepo-free npm-consumer smoke test | **List #2** born (`PUBLISHED_CELILO_PACKAGES`) |
| `8245af8f` | ce-i2i | Fetch sim caches at build-infra for consumers | Touched **both** lists |
| `27620459` | ce-3rs | Packer never regenerated the registry-server bundle; **"The real publish path already regenerates the bundle; only `pack-celilo-packages.ts` had diverged."** | — |
| `94ad3e2f` | — | Port `publish.sh` → TS | **List #3** (`publish/helpers.ts PACKAGES`) |
| `e30f5db6` | ce-77i.1 | Lift `command-registry`/`protocol`/`remote-client` into new `@celilo/core`; add it as a `workspace:^` dep of `@celilo/cli` | Updated **0 of 3** lists |

Two entries deserve emphasis.

**ISS-0103 was the right call and is not the villain.** Trusting bun's lock was
genuinely broken. But the fix introduced a name→version map built *from the
hardcoded list*, which converted "list is incomplete" from a harmless omission
into a hard build failure. The list went from a *packing manifest* to a *dependency
resolution oracle* — a much heavier job than it was designed for.

**ce-3rs is the same bug, already once.** Read its commit message: *"The real
publish path (`publish/workspace.ts`) already regenerates the bundle; only
`pack-celilo-packages.ts` had diverged."* Two implementations of "how to prepare
a `@celilo/*` package for publication" drifted apart. We fixed the instance
(regenerate the bundle in the packer too) and left the *duplication* in place.
This document exists because we did not fix the class the first time.

**The smoking gun** is the packer's own docstring, lines 9–16:

```
 * Their transitive @celilo/* dependency closure is:
 *   @celilo/cli         → @celilo/capabilities, @celilo/cli-display, @celilo/event-bus
 *   @celilo/event-bus   → (none)
 *   @celilo/e2e         → @celilo/cli-display, @celilo/event-bus
 *   ...
 * So 5 workspace packages need to land in the simulator.
```

That is **a transitive closure computed by hand and pasted into a comment.** It
is now factually wrong (`cli → core` and `core → cli-display` are missing), and
the literal `5` is duplicated in prose *and* in the list. A closure is a pure
function of the package graph. We wrote it down instead of computing it.

---

## The six sources of truth

Today, "which packages are in the `@celilo/*` release set" is answered in six
places. Only one of them is derived.

| # | Location | Purpose | Contents | Correct? |
|---|---|---|---|---|
| 1 | `pack-celilo-packages.ts:108` `PACKAGES_TO_PACK` | Pack tarballs for the e2e npm sim | 5 | ❌ missing `core` |
| 2 | `e2e/src/cli/build.ts:178` `PUBLISHED_CELILO_PACKAGES` | `stageFromPublic` fetches these in consumer mode | 5 | ❌ missing `core` |
| 3 | `publish/helpers.ts:21` `PACKAGES` | What `bun run publish` publishes, **hand-ordered** "leaves first" | 5 | ❌ missing `core`, `mcp`, `visualizer` |
| 4 | `install.sh:130` | The install roots | `cli`, `event-bus`, `e2e` | ✅ (this is *input*, not a copy) |
| 5 | `.changeset/config.json` `ignore` | Packages changesets won't version | `["@celilo/e2e"]` | ✅ |
| 6 | **changesets itself** | Derives the graph from `workspaces` globs | *derived* | ✅ **always** |

The correct closure, computed from the roots (#4) over the real graph:

```
@celilo/cli        → capabilities, cli-display, core, event-bus
@celilo/core       → cli-display          ← the edge nobody wrote down
@celilo/e2e        → cli-display, event-bus
@celilo/event-bus  → (none)
@celilo/capabilities → (none)
@celilo/cli-display  → (none)

closure(roots) = { cli, core, capabilities, cli-display, event-bus, e2e }  → 6, not 5
```

Note there are **two distinct sets**, which the current code conflates:

- **Set A — the install closure** (6): what the e2e sim must serve so
  `bun add -g @celilo/cli @celilo/event-bus @celilo/e2e` resolves. Drives lists #1, #2.
- **Set B — the publishable set** (8): every non-private workspace package.
  Adds `@celilo/mcp` and `@celilo/visualizer`. Drives list #3.

`Set A ⊂ Set B`. List #3 is currently a *stale copy of Set A, minus core* — which
is why the publish driver can't publish `mcp` or `visualizer` either.

---

## The four layered defects

Fixing only the top layer is the two-line patch. Each layer below it is
independently capable of producing the next incident.

### Defect 1 — `rewriteWorkspacePins` fails silently (proximate)

```ts
// pack-celilo-packages.ts:85-86
const version = versions.get(name);
if (!version) continue;          // ← an unknown workspace: dep is SKIPPED
```

An unrecognized `workspace:` dep is silently passed through, and the failure
surfaces later as a confusing `bun pm pack` error that names bun, not us. Had
this thrown, the error on run 617 would have been *"unknown workspace dep
@celilo/core — add it to the closure"*, and this would have been a five-minute
fix on the PR that caused it.

**This is the single highest-value line in the change.** It converts a silent,
delayed, misattributed failure into a loud, immediate, correctly-attributed one.

### Defect 2 — the closure is hand-maintained in three lists and one comment

A transitive closure is a pure function of data we already have
(`workspaces` globs + each `package.json`). We wrote it down four times. Every
copy is a drift vector. `publish/helpers.ts` additionally hand-maintains
**topological order** ("leaves first, then consumers") — a second thing that is
free to compute and expensive to remember.

### Defect 3 — the gate is blind to the change class that breaks it

`npm-consumer-smoke` triggers on:

```yaml
on:
  push:
    paths:
      - "packages/e2e/**"
      - "packages/registry-server/**"
      - "apps/celilo/scripts/publish.ts"     # ← this file DOES NOT EXIST
```

The commit that broke it (`e30f5db6`) touched `apps/celilo/package.json` and
`packages/core/**` — **matching none of these paths.** The gate never ran. The
break landed on main green and detonated days later on an unrelated PR that
happened to touch `packages/e2e/**`, where it looked like that PR's fault.

Worse, the third path is stale: `publish.ts` lives at `scripts/publish.ts` (a
thin re-export), with the real logic in `apps/celilo/src/cli/commands/publish/**`.
That trigger has been dead since `94ad3e2f`. **A gate whose trigger paths don't
include the inputs it validates is decorative.**

The inputs to this gate are the package graph — i.e. `**/package.json`. Nothing
in the trigger list mentions a `package.json`.

<!--COMMENT
Is there a way to lint this file to make sure it doesn't have stale paths?
-->

### Defect 4 — changesets and the publish driver are two different brains

Discussed below.

---

## How this relates to changesets

@psbanka's hypothesis — *"perhaps when we implemented changesets we did not think
about this aspect of the release properly"* — is correct, with a sharper edge
than expected.

**Changesets already solved this problem.** It derives the package graph from the
root `workspaces` globs. It knows `@celilo/core` exists. With
`updateInternalDependencies: "patch"`, it knows `@celilo/cli` depends on it and
will bump the internal range automatically. Changesets has never been wrong about
the graph and structurally cannot be.

**We adopted it as a versioning front-end and left four hardcoded back-ends
behind it.** That's the incoherence: two systems that both claim to know the
release set, one derived and always right, three hand-maintained and currently
wrong.

**Changesets made one specific failure mode worse.** Before changesets, an
operator hand-edited `package.json` to bump a version — a moment of human
attention on the exact file that encodes the graph. Now `bunx changeset version`
writes `@celilo/core@0.1.1` into `package.json` **automatically and correctly**,
and then:

- `publish/helpers.ts PACKAGES` doesn't list `packages/core` → the driver
  silently skips it → **it is never published**;
- `@celilo/cli`'s dep range is bumped to `^0.1.1` by changesets → cli publishes
  depending on a version of core **that does not exist on npm** → `bun add -g
  @celilo/cli` breaks on a real operator's box.

That is a live, fully-armed footgun today. #314 caught the first half of it by
luck during the mcp rollout ("an alpha `@celilo/cli` would have shipped depending
on `@celilo/core@^0.1.0` that isn't on npm") and worked around it with a manual
publish — which fixed the instance and left the mechanism intact.

**`changeset-check.yml` does not close this.** It asserts a `.changeset/*.md`
file exists in the diff. It does not validate which packages are named, whether
they're publishable, or whether the driver knows how to publish them. A changeset
naming `@celilo/core` passes the gate, versions correctly, and ships nothing.

<!--COMMENT
how can we fix this gap in validating named packages?
-->

**The conclusion for the design:** changesets is already the single source of
truth for the workspace graph. The fix is not to build a new one — it is to
**delete the other three and route everyone through the derivation changesets
already trusts.**

<!--COMMENT
Agreed!
-->

---

## Design Decisions

### D1 — Derive the closure; never declare it

Add one pure function, the only place that answers "what is in the set":

```ts
// Roots = exactly what install.sh installs. Small, stable, meaningful.
// Everything else is DERIVED. Adding a package to the set is never an edit here.
const INSTALL_ROOTS = ['@celilo/cli', '@celilo/event-bus', '@celilo/e2e'] as const;

interface WorkspacePackage {
  name: string;         // @celilo/core
  dir: string;          // packages/core
  version: string;      // 0.1.0
  private: boolean;
  celiloDeps: string[]; // workspace: deps on other @celilo/* packages
}

/** Every workspace package, read from the root `workspaces` globs. */
function readWorkspace(repoRoot: string): WorkspacePackage[];

/** Set A — transitive closure of INSTALL_ROOTS. Throws on a missing/cyclic edge. */
function installClosure(ws: WorkspacePackage[]): WorkspacePackage[];

/** Set B — every non-private package, topologically ordered (leaves first). */
function publishableSet(ws: WorkspacePackage[]): WorkspacePackage[];
```

This preserves the property the hardcoded list was reaching for. The list's
docstring says it's hardcoded *"so a typo in package.json or a future rename gets
caught at build time rather than at test time."* That is a **validation** goal,
and derivation satisfies it better: a rename that breaks an edge makes
`installClosure` throw *"@celilo/cli depends on @celilo/cor, which is not a
workspace package"*, naming the real problem. The old design caught renames only
of the five names someone remembered to list.

<!--COMMENT
agreed
-->

**Topological order comes free.** `publishableSet` sorts the graph instead of
trusting the hand-maintained "leaves first" comment in `helpers.ts`.

### D2 — `rewriteWorkspacePins` must throw on an unknown `workspace:` dep

Change `if (!version) continue;` to a throw naming the dep and the package. Even
with D1 shipped, this is the backstop that guarantees the next gap is loud. **Do
this even if the rest of the plan is deferred.**

<!--COMMENT
Agreed
-->

### D3 — Where the derivation lives (constraint-driven)

> **Correction (see Implementation notes):** the premise below — that
> `publish/helpers.ts` "runs in the monorepo" — is **wrong**. The publish command
> ships in the consumer `@celilo/cli`, so its derivation had to be made *lazy* (a
> function, not a module-load const) to avoid throwing at import in a consumer
> install. The table's "Derive" verdict still holds; only the "runs in monorepo"
> justification was mistaken.

Three of the four consumers run **in the monorepo** and can import a shared
module. One cannot:

`packages/e2e/src/cli/build.ts` ships *inside the published `@celilo/e2e`
tarball* and runs `stageFromPublic` on a consumer's machine with **no monorepo
present**. It cannot read `apps/celilo/package.json` at runtime. This is the real
reason list #2 exists, and it is a legitimate constraint — not an oversight.

So the honest design is a split:

| Consumer | Runs where | Treatment |
|---|---|---|
| `pack-celilo-packages.ts` | monorepo | **Derive.** Delete `PACKAGES_TO_PACK`. |
| `publish/helpers.ts` | monorepo | **Derive** (Set B, topo-sorted). Delete `PACKAGES`. |
| `e2e/src/cli/build.ts` | consumer, no monorepo | **Keep the literal** + a test that pins it to the derived closure. |

Two lists die. The third survives as a *checked duplicate* that cannot drift,
because a unit test fails the moment it disagrees with the derivation.

Home for the shared module: `scripts/workspace-graph.ts` at the repo root,
imported relatively by both monorepo consumers (matching the existing
`REPO_ROOT`-relative convention in both files). It is build-time-only tooling and
should **not** become a published package — that would add a graph edge to solve
a problem about graph edges.

Alternative considered: have build.ts derive the closure at runtime from the
consumer's installed node_modules (read @celilo/cli's package.json deps from
node_modules/). Elegant — no literal at all — but it makes stageFromPublic's
behavior depend on install order and partial-install states, and it can't know
about a package that failed to install. Recommend the checked-literal instead.
Flagging for your call.

<!--COMMENT
Agreed. The `scripts/workspace-graph.ts` is the way to go.
-->

### D4 — Fix the gate's trigger paths

```yaml
on:
  push:
    paths:
      - "packages/e2e/**"
      - "packages/registry-server/**"
      - "apps/celilo/src/cli/commands/publish/**"   # was: apps/celilo/scripts/publish.ts (dead)
      - "scripts/publish.ts"
      - "scripts/workspace-graph.ts"
      - "**/package.json"                            # ← the actual input
      - ".changeset/config.json"
```

`**/package.json` is the load-bearing addition: it is precisely the change class
that mutates the graph, and precisely what was missing. This makes the job run on
more PRs — acceptable, because the job is the tripwire for exactly these changes.

<!-- Open question: this makes a heavy Docker job run on any package.json touch
(including a devDependency bump). Options: (a) accept it, (b) narrow to the
workspace package.jsons only — apps/*/package.json, packages/*/package.json,
package.json — (c) leave the heavy job path-filtered and put the cheap derivation
test in ci.yml (which runs on every PR), so drift is caught in seconds and the
smoke test stays a tripwire. I lean (c) + (b). -->

<!--COMMENT
Great. Agree on c + b.
-->

### D5 — Reconcile the publish driver with reality (folds in #314)

`publishableSet` returns eight packages; the driver currently knows five. Once it
derives the set, `@celilo/core`, `@celilo/mcp`, and `@celilo/visualizer` enter the
plan — which immediately hits #314: the driver can't bootstrap a package that
isn't on npm. All three *are* on npm now (published by hand), so this is not
blocking today, but the next new package re-enters that trap. **#314 and this
document should ship together**; D1 makes the driver *aware* of new packages, and
#314's `--initial`/auto-bootstrap makes it *able to publish* them. Aware-but-unable
is a better failure than unaware (it errors instead of silently skipping), but the
pair is the real fix.

---

## Implementation Plan

Phased so each phase is independently valuable and independently revertable.

### Phase 0 — Unbreak main (immediate, separate PR)

Add `@celilo/core` to lists #1, #2, #3. Green CI. **Explicitly a stopgap**; the
PR description links this doc. Phase 0 is the "twiddling files" fix — it ships
only because main should not stay red while we design.

### Phase 1 — Loud failure (small, high value)

- `rewriteWorkspacePins`: throw on unknown `workspace:` dep (D2).
- Unit test: a synthetic package with a `workspace:^` dep absent from the map
  throws with a message naming the dep.

Ships the backstop before the refactor, so the refactor itself is guarded.

### Phase 2 — The derivation

- Add `scripts/workspace-graph.ts` (D1): `readWorkspace`, `installClosure`,
  `publishableSet`. Pure functions over an injected package list; disk read is a
  thin wrapper (Rule 10.1 — policy/planning separated from I/O).
- Unit tests over synthetic graphs: closure correctness, topo order, missing-edge
  throws, cycle detection.

### Phase 3 — Route the consumers through it

- `pack-celilo-packages.ts`: delete `PACKAGES_TO_PACK`, call `installClosure`.
  **Delete the hand-computed closure comment** (lines 9–16) — it is the artifact
  this whole document is about.
- `publish/helpers.ts`: delete `PACKAGES`, call `publishableSet`.
- `e2e/src/cli/build.ts`: keep the literal, add the recurrence test (D3).

Per Rule 3.9: the old names are **deleted**, not aliased. No `PACKAGES_TO_PACK ??
derived` fallback — that would let stale tests stay green and hide the next gap.
Deleting the constant is what makes `tsc` enumerate every stale reference.

### Phase 4 — Close the gates

- Trigger paths (D4).
- The derivation test runs in `ci.yml` (every PR), not just the heavy smoke job.

### Phase 5 — Publish driver (#314)

Bootstrap-new-package support. Tracked in #314; referenced here for sequencing.

---

## Testing Strategy

The recurrence gates — the part that makes "forever" real. Each one fails on a
*different* layer, so no single mistake can slip through all of them.

1. **`workspace-graph.test.ts`** — pure, synthetic graphs. Closure, topo order,
   missing edge throws, cycle throws. No disk, no network.

2. **`published-packages-in-sync.test.ts`** — the drift killer. Asserts
   `build.ts`'s `PUBLISHED_CELILO_PACKAGES` **equals** `installClosure(readWorkspace())`
   against the real repo. This is the one test that would have failed the instant
   `e30f5db6` landed. Runs in `ci.yml`, in seconds, on every PR.

3. **`rewrite-workspace-pins.test.ts`** — an unknown `workspace:` dep throws
   (Phase 1).

4. **Publish-plan test (#314)** — a workspace graph with an unpublished dep
   yields a plan that *includes* it, ordered before its dependents.

5. **`npm-consumer-smoke`** — stays as the end-to-end tripwire, now with trigger
   paths that actually include its inputs.

Gate #2 is the keystone. Everything else is depth.

---

## Critical Files

**New**
- `scripts/workspace-graph.ts` — the single derivation
- `scripts/workspace-graph.test.ts`
- `packages/e2e/tests/published-packages-in-sync.test.ts`

**Modified**
- `packages/e2e/scripts/pack-celilo-packages.ts` — derive; throw on unknown pin; delete the closure comment
- `packages/e2e/src/cli/build.ts` — keep literal, now test-pinned
- `apps/celilo/src/cli/commands/publish/helpers.ts` — derive Set B, topo-sorted
- `.forgejo/workflows/npm-consumer-smoke.yml` — trigger paths
- `.forgejo/workflows/ci.yml` — run the sync test

**Reference**
- `modules/celilo-website/site/public/install.sh` — the roots (input to the closure)
- `.changeset/config.json` — `ignore` list
- `apps/celilo/designs/FORGEJO_CI_PUBLISH.md` — release flow
- Issue #314 — publish-driver bootstrap

---

## Open Questions for Review

1. **D3 alternative** — runtime derivation in `build.ts` from installed
   `node_modules` vs. the checked literal? I recommend the checked literal.

agreed.
  
2. **D4 breadth** — is `**/package.json` too broad a trigger for a heavy Docker
   job? I lean toward narrowing the smoke trigger to workspace `package.json`s
   and putting the cheap sync test in `ci.yml`.

agreed.
  
3. **Set B membership** — should `@celilo/visualizer` and `@celilo/mcp` really be
   in the publishable set? Both are public on npm today. If either is meant to be
   internal, `private: true` is the declaration and the derivation handles it for
   free. **This is a product call, not a tooling one.**

neither is internal.
  
4. **`@celilo/core` on npm** — the repo's `cli@0.11.0` ≠ npm's `cli@0.11.0`
   (different deps). Confirm the next release bumps cli so the two reconverge.

yes; confirmed.
  
5. **`.changeset/config.json` `ignore: ["@celilo/e2e"]`** — why is e2e excluded
   from changesets versioning while still being published? This is a sixth
   source of truth and I don't understand its rationale. Worth documenting or
   removing.

Should not be ignored. Do not know why this was the case.
  
6. **Sequencing** — ship Phase 0 alone first, or hold main red until Phase 1–4?
   I recommend Phase 0 now, rest as one reviewable PR.

Agreed
