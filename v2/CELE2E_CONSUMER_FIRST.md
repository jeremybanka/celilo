# `cele2e` is a Consumer Tool

## Status

**Draft — for operator review.** 2026-07-16.

**Consolidates and supersedes:**
- [[v2/NPM_CONSUMER_E2E_PATH.md]] (2026-07-03, bead `ce-qwz`) — decisions **1A**,
  **2B**, **3**. All shipped (`ce-w8v`, `ce-i2i`, `ce-fo6`, `ce-5qp`, `ce-1pe`
  closed). Its decisions are **carried forward intact** below, not reopened.
- [[v2/MODULES_SHIP_E2E_FIXTURES.md]] (2026-05-12, rewritten 05-13) — settled
  decisions **S1–S7** carried forward; open questions **Q1–Q4** re-framed by the
  thesis below (Q2 and Q3 largely dissolve; Q1 narrows).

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

This is precisely what [[v2/MODULES_SHIP_E2E_FIXTURES.md]] **S3** predicted:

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

## Decisions carried forward (not reopened)

From [[v2/NPM_CONSUMER_E2E_PATH.md]] — decided, shipped, still right:

- **1A** — the monorepo-free consumer path is first-class and CI-tested. This
  document strengthens 1A: it becomes the *only* shipped path.
- **2B** — netapps fetched from the public registry at build-infra; no bundling.
- **3** — all sim-content caches follow the same rule: fetch from public sources at
  build-infra, keep the test run hermetic.

From [[v2/MODULES_SHIP_E2E_FIXTURES.md]] — S1–S7 stand. **S3 is promoted from
"settled but unimplemented" to the organizing principle of this document.**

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

[[v2/MODULES_SHIP_E2E_FIXTURES.md]]'s central open question was: deploy the real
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

## Open questions for the operator

1. **Does use-case 2 need `cele2e` at all?** The operator's framing says "not
   really." If literally true, Phase 4 is smaller than written: celilo's dev loop
   uses workspace scripts and the published package is purely a customer artifact.
   If celilo's own CI still wants the binary, D2's explicit-injection contract has
   to cover every input it needs. **Which is it?**
2. **Is `ce-z1b` (NPM_CACHE_NODE 3.1) the intended endgame for the registry sim?**
   Once the real private registry exists, `Dockerfile.npm-registry-sim` and
   `packages/e2e/npm-registry-server/` (whose header admits it "mirrors
   `packages/registry-server/`'s shape but is a separate program") are redundant.
   That is a third demolition of the same ground and worth sequencing deliberately.
3. **Phase 0 now, or wait?** Recommend now — it is a handful of lines, correct
   under every future here, and it is the live crash.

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

**Reference:** [[v2/NPM_CONSUMER_E2E_PATH.md]], [[v2/MODULES_SHIP_E2E_FIXTURES.md]],
[[v2/PUBLILO_CLI.md]], [[v2/NPM_CACHE_NODE.md]].
