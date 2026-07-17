# Modules Ship Their Own E2E Fixtures

> **⚠️ Superseded (2026-07-16) by [[v2/CELE2E_CONSUMER_FIRST.md]].** Settled
> decisions S1–S7 are carried forward there; open questions Q1–Q4 are re-framed by
> the consumer-first thesis (Q2/Q3 largely dissolve, Q1 narrows). Kept for the
> Path A/B analysis and migration detail, which the successor cites rather than
> repeats.

## Status

**Draft.** 2026-05-12. Architectural conversation about how to invert
the current ownership: e2e variants of modules belong to the module, not
to `@celilo/e2e`. This rewrite (2026-05-13) is more survey than
commitment — several of the original "design decisions" turned out to
be premature. Real decisions noted as **Settled**; open architectural
questions noted with pros/cons rather than answers.

## Context

Today, `@celilo/e2e` bundles its own test-time analogues of celilo
modules:

| Production module | E2E analogue (today, inside @celilo/e2e) |
|---|---|
| `modules/celilo-website/` | `packages/e2e/docker/Dockerfile.celilo-website-sim` + `packages/e2e/simulators/celilo-website/` |
| `modules/celilo-registry/` (npm-style) | `packages/e2e/docker/Dockerfile.npm-registry-sim` + `packages/e2e/npm-registry-server/` |
| `modules/namecheap/` | `packages/e2e/docker/Dockerfile.namecheap-dns` + `packages/e2e/config/dns/...` |
| `modules/greenwave/` | `packages/e2e/docker/Dockerfile.greenwave-sim` |
| `modules/iptables/` | `packages/e2e/docker/Dockerfile.firewall` |
| (and so on — ~12 of the 20 dockerfiles in @celilo/e2e are
   per-module-variant fixtures) | |

Every one of these "-sim" variants is a parallel-evolution problem.
When you change `modules/celilo-website/`, you have to remember to
update `packages/e2e/docker/Dockerfile.celilo-website-sim` AND
`packages/e2e/simulators/celilo-website/Caddyfile` etc. The drift
between the two is invisible until a test fails.

It's also the root cause of the npm-consumer bug class shaken out on
2026-05-12. When `@celilo/e2e` ships as an npm package, all the
per-module-variant content has to be either (a) bundled in the tarball
(growing it), (b) staged at publish time and shipped (the
`.celilo-website-cache` approach we just adopted), or (c) skipped /
broken in consumers. None of these are good.

There's a more obvious option that hasn't been taken: **modules already
publish themselves to celilo.computer**. The registry is right there.
`cele2e` could download module artifacts at test-time, not bundle them.

User's framing (2026-05-12):

> seems like a shame that it doesn't download all the modules from the
> celilo registry, since it's right there. cele2e doesn't need to ship
> its own modules baked in.

> I think this might speak to having celilo modules have an "e2e mode"
> whatever this "-sim" variant of "celilo-website" is, I bet it could
> just be something the normal module does, and that way `cele2e` can
> just DOWNLOAD the module from celilo.computer rather than have a
> bundled tarball.

And, looking harder, an even stronger framing — the "-sim" variant
might not need to exist as a separate thing AT ALL:

> Why don't we have cele2e:
>
> 1. Build the basic simulated network environment, including pebble
>    server, transparent proxy, dns server — just the most fundamental
>    infrastructure.
> 2. If an e2e test wants a certain module added to the environment,
>    it can ask for it. cele2e will download the module, provision a
>    machine for it in the environment it wants, and run through that
>    package's installation, and restore a "seed backup" for it.
> 3. Then the system can save off that docker container for future
>    tests.
>
> Alternatively: when the module runs its own e2e tests, it has the
> ability to have a "test" which is special and is for the purpose of
> generating a Docker OCI image. That image is bundled and shipped
> with the module. Whenever cele2e wants to add that module to the e2e
> test environment, it uses that pre-built image.

These two — call them **Path A** and **Path B** — are the
real architectural choice.

## Settled Decisions

These don't need further discussion; they fall out of the framing above:

**S1. `@celilo/e2e` owns "the simulated internet," nothing else.**
The package retains: topology generation (`docker-compose-generator.ts`),
the networks (DNS hierarchy, public/private boundary, firewalls), the
generic third-party simulators (Pebble for ACME, apt-cache, the
SSH-target stub, the management container that runs `celilo`).
Everything that's "the e2e variant of celilo-website" goes away — that
behavior lives in celilo-website itself, however we end up routing it.

**S2. Modules fetched from celilo.computer at test setup time.**
No bundling them in `@celilo/e2e`'s tarball. The registry is right
there. This eliminates four of the five npm-consumer bug variants
from 2026-05-12 by removing the bundling pipeline entirely.

**S3. Monorepo dev mode is opt-in via flag, not implicit detection.**
`cele2e build-infra --local modules/celilo-website` overrides
fetch-from-registry for one (or more) modules during local iteration.
No `import.meta.dir`-based environment guessing. Behavior is the same
in monorepo and consumer; the only difference is whether `--local` is
passed. Kills npm-consumer bug variants #1 and #5 at the source.

**S4. Seed/test data uses the existing backup-restore mechanism.**
A module that needs test-time data (namecheap-DNS zones; a pre-populated
database) ships a "seed backup" — same file format and same restore
hook as a production backup. cele2e calls the module's standard
`restore-backup` action after install. No new "fixture seed-data"
concept. (The original `bootstrap_data: yaml-in-a-file` idea was wrong;
the seed has to be an opaque blob the module restores via its own
logic, not a yaml description for the harness to interpret.)

**S5. Module trust extends to fixture trust.**
A module's authority to deploy on your network is the same authority
it has to participate in your simulator. No separate "first-party
blessed" vs. "third-party untrusted" tier. Operators who install a
module are trusting it; the simulator inherits that trust.

**S6. Network membership comes from the module's existing manifest.**
Modules already declare `requires.system.zone` in `manifest.yml`.
The e2e harness reads that to decide which network the module's target
container attaches to. No re-declaration in a fixture-specific file.

**S7. The harness allocates IPs, never the module.**
Modules never claim IP addresses for themselves in e2e. The harness
assigns from each zone's subnet. Avoids the obvious conflicts.

## Open Architectural Question 1 — Path A or Path B?

### Path A — Deploy the real module + restore seed backup

The test scenario says "I want module X in zone Y." cele2e:
1. Fetches X's `.netapp` from celilo.computer.
2. Provisions a target container (the existing
   `Dockerfile.target-machine` stub) in zone Y.
3. Runs X's normal Ansible install onto the target.
4. Restores X's seed backup, if any, via the module's standard restore
   hook.
5. Test proceeds against the deployed instance.

**Pros:**
- **Closest fidelity to production.** The thing the operator deploys
  IS the thing tested. No drift opportunity.
- **No parallel evolution.** One Ansible role, one install path, one
  set of capability declarations. Update the module → tests
  automatically use the updated module.
- **Idiomatic.** Same hooks, same conventions, same tools every other
  module uses. Module author writes a module, not a module-plus-a-sim.
- **The simulator is honest.** What gets tested is what gets shipped.

**Cons:**
- **Slow.** Every test run pays the install cost. For modules with
  heavy install steps (`celilo-website` does an astro build;
  `celilo-registry` compiles bun binaries) this can be minutes per
  fixture. Caching (Q3 below) helps but doesn't eliminate cold-start
  cost.
- **Network-sensitive.** If the module's install reaches outside the
  simulator (an apt repo not in apt-cache, a CDN we don't proxy), the
  install fails inside the simulated internet. Every such dependency
  has to be either pre-cached or simulated.
- **Test environment becomes the contract.** Modules must install
  successfully in a constrained Docker environment without surprises.
  Most should — they install on real LXCs/VMs anyway — but it's an
  implicit additional contract.
- **Bake-step semantics.** The current management image is "baked" by
  running install.sh against the simulator (see
  `e2e-bake-management`). Path A makes every module the same shape —
  every fixture is a baked image. That's conceptually clean but means
  the bake step's complexity multiplies.

### Path B — Module ships a pre-built test container

Module author writes a one-time `module test --bake-image` action
that produces a Docker OCI image of the module in a known-good state.
That image is published (somewhere — see Q4) and pulled by cele2e on
demand:
1. Test says "I want module X."
2. cele2e `docker pull <X's-test-image>:<version>`.
3. Container starts. Test proceeds.

**Pros:**
- **Fast.** Setup is image pull, no install. Heavy build cost moves to
  the publisher's CI (once per release) instead of every test run.
- **Self-contained.** Module author has full control of the test
  container's contents.
- **Familiar shape.** This is what `@celilo/e2e`-shipped Dockerfiles
  do today, just relocated to the module.

**Cons:**
- **Parallel evolution returns.** The test image is a separate
  artifact from the production deploy. Author must rebuild + republish
  when production code changes. This is precisely the bug class we're
  trying to eliminate — moving the failure mode from
  `packages/e2e/docker/` into `modules/<name>/`.
- **Image hosting question (Q4).** Where does the OCI image live?
  celilo.computer becoming an OCI distribution endpoint feels like a
  scope expansion the operator has reservations about. DockerHub is an
  external dependency. A separate operator-hosted image registry is
  another module to deploy + maintain.
- **Drift surface inside the image.** "Module author can put whatever
  they want inside the image" is exactly the freedom that lets prod
  and test diverge over time.
- **Inspection harder.** A baked image is opaque. Path A's installed
  container can be inspected with `docker exec` and you see the
  module's normal filesystem layout. A Path B image is whatever the
  author committed.

### Hybrid

Each module author chooses. Default to Path A; opt into Path B by
adding the bake-image action and ref to the manifest. Modules with
multi-minute install times (probably: celilo-website with its astro
build, celilo-registry with its bun-binary compile) opt in.

**Pros:**
- Right tool for each job.
- Low-cost modules stay simple.

**Cons:**
- Two trust+toolchain paths to support inside cele2e.
- The "fast cold-start" benefit only materializes for the modules
  that opt in — which are exactly the ones where the cost is most
  visible. So the hybrid does deliver where it matters, but the
  cele2e implementation has to support both forever.

## Open Architectural Question 2 — does a module have an `e2e/` directory?

### Argument for "no"

Everything a module needs for e2e is already expressible in the
existing structure:

- **Seed data** → `modules/<name>/seed/` (or `backups/seed/`). Same
  shape as production backup data. Restored by the module's standard
  restore hook.
- **Smoke tests** → `modules/<name>/tests/`. Already the place a
  module's tests live.
- **Network zone** → `manifest.yml:requires.system.zone`. Already
  there.

There's nothing left to put in a separate `e2e/` that doesn't fit
somewhere we already have. Adding `e2e/` is a new namespace for the
sake of having one.

### Argument for "yes — minimal e2e/ for test-environment-only concerns"

There ARE concerns that genuinely only make sense in the simulator:

- **Cert overrides.** "When deployed in cele2e, use the Pebble CA cert
  rather than Let's Encrypt." Production code shouldn't have any code
  path that knows about Pebble; an `e2e/` config can carry the
  override without polluting production manifest variables.
- **Mock-mode flags.** "When running in cele2e, skip the real SMTP
  send and accept all login attempts." Same idea.
- **Path B's image ref.** If a module opts into Path B, the OCI
  reference has to go somewhere. `e2e/oci.ref` is the natural place.
- **Smoke-test thresholds tuned for simulator timing** (the simulator
  may be slower than production; smoke-test timeouts may need to be
  e2e-specific).

These ARE module-internal concerns — they belong with the module, not
the e2e harness. But "with the module" doesn't have to mean a
dedicated `e2e/` directory. They could be a separate top-level
`e2e:` block inside `manifest.yml`, on equal footing with the
existing `requires:` and `provides:` blocks. Same content; one less
directory.

**The decision probably depends on Path A vs B**: under Path A most
modules have nothing test-environment-specific (just an Ansible
install + a seed backup). Under Path B, every Path-B module needs at
least an OCI ref, which makes the per-module e2e namespace pay rent.

## Open Architectural Question 3 — caching of installed-module containers

If Path A (deploy-real) is the dominant path, install time becomes the
operator's pain. Caching the installed result is the obvious answer:
after running X's install once, `docker commit` the resulting
container, tag as `celilo-e2e-cache/<X>@<version>+<seed-hash>`. Next
test with the same `version` + `seed-hash` skips reinstall.

### MVP caching

Implement the cache from day one of Path A. Invalidation key includes
both the module version AND a hash of the seed backup content (so seed
data changes bust the cache).

**Pros:**
- Huge speedup on rerun. First test pays install; subsequent ones are
  pull-from-local.
- Solves Path A's largest weakness.
- Makes Path A competitive with Path B on speed (after first run).

**Cons:**
- Cache invalidation is the second hard thing in computer science. A
  silent "stale cache" (cache didn't bust on a change it should have)
  is the worst kind of test-environment bug — "test passed locally but
  fails after I clear cache" is a horrible debugging experience.
- Disk usage. Each cached module is a full image (could be hundreds
  of MB).
- Cache pollution: stale entries for modules you no longer test.
- New surface for the harness to manage (cache directory, GC, eviction
  policy, manual `cele2e cache clear`).

### Defer caching

First release just installs each module fresh per test run. Operators
who can't tolerate it can use Path B for slow modules (assuming
hybrid).

**Pros:**
- One less thing to design/build/maintain.
- No cache invalidation bugs.
- Encourages module authors to keep installs fast (a Good Thing
  generally).

**Cons:**
- Operators with slow hardware suffer.
- May make Path A non-viable for production use.
- Decision deferred = test cycle pain in the meantime.

## Open Architectural Question 4 — if Path B, where do OCI images live?

(Only relevant if we adopt Path B or hybrid.)

- **celilo.computer as OCI registry.** Add an OCI distribution-spec
  endpoint to celilo-registry. Same auth, same trust chain as the
  netapp registry. Operator reservation: "sounds bad" — feels like
  scope expansion for the registry server.
- **DockerHub** for v1. Smallest implementation cost; external
  dependency.
- **Operator-hosted Harbor / similar.** A separate module to deploy
  and maintain.
- **Inside the .netapp itself.** Compress the image into the netapp
  archive. cele2e extracts and loads via `docker load`. Hacky but
  keeps everything in the existing storage path.

## What's NOT in flight either way

Worth being explicit about the things the simulator already handles
generically that don't change under either path:

- DNS hierarchy (root → TLD → namecheap), all simulator IPs.
- Public/private boundary (the `internet-external` / `isp-external` /
  zone-network split).
- ACME via Pebble.
- apt-cache for package installs.
- Firewalls (fw-isp, fw-main).
- Management container that runs `celilo` commands.
- The `target-machine` stub container the simulator provisions for
  each fixture.

These live in @celilo/e2e and don't move regardless of which path
we pick.

## Implementation Plan (sketch, contingent on Q1/Q2/Q3/Q4)

Whether Path A, Path B, or hybrid, the early phases are the same:

**Phase 1 — `cele2e` becomes a registry consumer (registry-side).**
- `cele2e build-infra --from-registry`: fetches modules from
  celilo.computer at setup time.
- `--local <path>`: monorepo dev override; multiple `--local`s
  supported.
- Keep existing per-module Dockerfiles working in parallel as
  fallback during migration.

**Phase 2 — Pick one easy module to migrate as a proof-of-concept.**
Candidates: `namecheap-dns` (small install, seed-data-only) is the
obvious first try. Migrate via Path A; learn from it. Decision on
Path A vs B for harder modules (celilo-website, celilo-registry) gets
informed by the migration's actual costs.

**Phase 3 — Decide Q1/Q2/Q3 based on Phase 2 evidence.**
Operator observation of "how slow is Path A actually?" beats
speculation. May be Path A wins universally if installs aren't as bad
as predicted. May be hybrid is needed.

**Phase 4+ — Migrate remaining first-party fixtures.**
Per-module decisions about Path A vs B. Per-module migrations.

## Testing Strategy

The signature test for this whole effort: **`cd /tmp/freshdir &&
bun add -g @celilo/e2e@<just-published> && cele2e build-infra` should
succeed end-to-end with zero monorepo context.** This was the manual
gap identified at the end of the 2026-05-12 shakeout. Once Phase 1 is
in, this becomes a real CI step.

Beyond that:
- Each migrated module gets its own e2e test in the existing
  `packages/e2e/tests/` set, exercising deploy + smoke.
- A scenario test that loads multiple modules into the same simulator
  (the existing install-sh test is the model).

## Migration Notes

Big rip — ~12 Dockerfiles eventually move out of
`packages/e2e/docker/`. The exact destinations depend on Q1.

Migration is incremental. Phases 1+2 add the new mechanism without
removing the old; Phase 4 migrates fixtures one at a time. No flag
day. Both mechanisms can coexist indefinitely.

## Critical Files (contingent)

**New (path-agnostic):**
- `packages/e2e/src/fixture-loader.ts` — fetches modules from
  celilo.computer (or local via `--local`).
- New CLI flag handling in `packages/e2e/src/cli/build.ts`.

**Modified:**
- `packages/e2e/src/docker-compose-generator.ts` — accepts fixture
  list rather than hardcoding per-module services.
- `apps/celilo/src/cli/commands/module-package.ts` — possibly
  includes `seed/` directory in netapp (Path A).

**Removed (eventually):**
- `packages/e2e/docker/Dockerfile.celilo-website-sim`,
  `Dockerfile.npm-registry-sim`, `Dockerfile.namecheap-dns`,
  `Dockerfile.greenwave-sim`, `Dockerfile.firewall`, etc. (~12 files).
- `packages/e2e/simulators/<name>/` per-fixture config dirs.
- `packages/e2e/scripts/pack-celilo-packages.ts` — under Path A, no
  longer needed (fixtures don't depend on workspace tarballs being
  staged; install.sh inside the management container fetches from npm
  via the simulator like every other apt-style install).

## Naming note — `cele2e` is migrating

Per [[v2/PUBLILO_CLI.md]] decision 1, the `cele2e` binary is being
renamed/relocated:
- `cele2e run` → `celilo test`
- `cele2e build-infra` → `celilo publish e2e` (it's a publish, of the
  test environment)
- `cele2e shell`, `cele2e status` → `celilo test shell`, `celilo test status`

This doc still says `cele2e` for the current binary name. The
fetch-from-registry behavior described in S2 and the `--local` flag
in S3 land on whichever spelling exists when the work happens
(probably `celilo test build-infra --from-registry` and
`celilo test build-infra --local <path>` post-migration). The
behaviors don't change; the command name does.

## Subsuming `cele2e build-infra` into `celilo publish e2e`

(Previously [[v2/PUBLILO_CLI.md]] Phase 6, moved here on 2026-05-17
because the work is gated on this spec's Phase 2 landing — keeping
it co-located with the prerequisite makes linear scheduling
easier.)

**Status.** Deferred until this spec's Phase 2 has landed. Once
modules ship their own e2e fixtures, `cele2e build-infra`'s scope
shrinks dramatically: it becomes "fetch fixtures from the registry
+ generate the topology compose file." That residual work is a
natural fit for `celilo publish e2e` (it's a publish, of the test
environment), so absorbing it is mostly a code move with a
rename.

**What changes.**
- The current `apps/celilo/src/cli/commands/test-*` surface (or
  `packages/e2e/src/cli/build.ts`, depending on where the migration
  has landed by then) folds into the existing
  `apps/celilo/src/cli/commands/publish/` directory structure.
- A new `commands/publish/e2e.ts` planner + executor pair joins the
  existing four (workspace / consumer-pins / global-install /
  module-registry). Same plan/execute discipline.
- `cele2e build-infra` can stay as a thin wrapper for muscle
  memory, the same way `scripts/publish.ts` is now a shim around
  `celilo publish`. Or it goes away entirely once the muscle memory
  has migrated. Decision deferred.

**What stays in `@celilo/e2e`.**
- Container topology generation, fixture orchestration, the actual
  test runner. Those are e2e-specific concerns, not publish
  concerns; the migration is about who owns the FIXTURE-PUBLISH
  step, not the test-RUN step.

**Why this gates on this spec's Phase 2.**
- Before fixtures live on the registry, `cele2e build-infra` has
  to bundle Dockerfiles + simulator configs locally. That's the
  current ~12 Dockerfiles + ~5 simulator dirs. Absorbing that into
  `celilo publish` would just move complexity around.
- After this spec's Phase 2, those fixtures are registry-fetched.
  `cele2e build-infra` is reduced to glue (fetch + compose gen),
  which is the natural shape for a `celilo publish` subcommand.

**Effort estimate.** A few hours of code move + tests, contingent
on Phase 2's exact shape. Doesn't unblock anything else; do it
when the operator decides the surface is stable enough to
consolidate.

## Related

- [[v2/PUBLILO_CLI.md]] — `publilo` understands per-module publishing
  whether modules carry e2e content or not. If Path B is adopted,
  `publilo` learns to invoke the bake-image step at module publish
  time.
- [[v2/NPM_CACHE_NODE.md]] — separate concern, no overlap. (The
  earlier suggestion of overlapping with celilo.computer's OCI
  endpoint is dropped given the operator reservation on that.)
- [[v2/BUILD_BUS.md]] — when a fixture's source module publishes, its
  downstream tests subscribe and re-run. Same flow as production
  build-bus.
- [[v2/MANAGEMENT_AS_NETAPP.md]] — `celilo-mgmt` becomes a module
  with its own e2e fixture. Same migration story applies to it.
- `docs/CLAUDE_HARNESS_OOM_INVESTIGATION.md` — orthogonal but
  related; Phase 1's fetch-from-registry shouldn't change the OOM
  characteristics.
