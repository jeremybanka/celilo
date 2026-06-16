# Forgejo CI/CD — celilo's build + publish moves to the forge; celilo-mgr deploys

> **Status:** Re-architected 2026-06-15 after the back-half reframe. Phase 0
> (toolchain) + Phase 1 (validation CI) **SHIPPED & merged** — green on the live
> runner, a required check on `main`. This revision recasts the back half around
> one insight: **the forge builds + publishes; celilo-mgr only deploys.** Ready
> for markup.

## The evolution (why this doc changed shape)

celilo is individuating. A week ago it was one laptop that **developed, built,
and deployed** — all three on the same box. As it matures the roles have
differentiated, and each system earns its own dignity:

- **Develop** — the laptop (only).
- **Build + publish** — the forge / CI (new capability, now online).
- **Deploy** — celilo-mgr: a specialized coordination + deployment system.

So **celilo-mgr is no longer a build system.** Installing build tooling on it now
reads as a security problem *and* an architecture/power problem — it's an internal
coordination node, not a build box. The forge does the building. This explicitly
**retires `project_build_bus_vision`'s celilo-mgr-as-build-bus** — the forge *is*
the build bus now.

**Single-system celilo stays first-class.** A fresh operator trying celilo, and
our own e2e harness, still run develop+build+deploy on one box. The distributed
pipeline below is what celilo *grows into* in production — never a requirement.
The architecture must keep supporting both: the monolith for trial/e2e, the split
for production.

## Architecture: two runner profiles + a merge-triggered pipeline

**Two runner profiles, separated by trust + need:**

- **`light` (native / mise) — validation.** PR-triggered: `mise install` →
  `bun install` → `test:unit` → biome → tsc. **No secrets, minimal surface.**
  ✅ shipped (Phase 1).
- **`builder` (Docker) — build + publish + heavy tests.** Merge-triggered: the
  changesets release pipeline, the `.deb` build, plus the `integration` suite +
  cele2e (the tool-bound tests we split out of `unit`). **Holds the secrets,
  builds artifacts, runs hermetic containers** — so the npm/registry/apt tokens
  never sit on a shared mutable host. This is where the builder profile (was D5)
  stops being optional.

**The pipeline — PR → merge → ship → deploy:**

1. **PR** carries a **changeset** (declared bump + note) → **`light`** validates.
2. **Merge to `main`** → **`builder`** runs the release:
   **changesets** versions (bumps + changelogs) + publishes `@celilo/*` to npm and
   modules to the registry → **builds the `.deb` (multi-arch) + `apt_publish`es
   it** → **cuts a Forgejo release** whose body manifests exactly what shipped.
3. **celilo-mgr polls the release** → routes deploy by *what changed* → verifies.
4. **Nothing releases from the laptop.** The forge is the single release origin.

## Decisions (settled this pass)

### D-A — Changesets is the release engine (replaces `scripts/publish.ts`)

PRs carry a **changeset file** (declared bump + human note). On merge, the
changesets action computes versions, writes changelogs, and publishes — so
docs-only PRs don't ship, and no human picks a version number at release time.
This **retires most of `scripts/publish.ts`'s** custom interactive logic. (Its
hard-won knowledge — the stale-manifest / bundled-dep / `.deb` ordering gates —
moves into the changeset publish step or the `.deb` build job, not a custom CLI.)

### D-B — Alpha vs release is the operator's call, per release

Use changesets' **pre-release / snapshot mode**: the operator decides at release
time whether a merge cuts an `-alpha.N` or a real `X.Y.Z`. We do **not** force
always-alpha yet — that's correct only once there's **automated downstream
validation** (lunacycle e2e in CI) to gate promotion. Until then, the human keeps
the alpha-vs-promote judgment, just expressed through the changeset, not the laptop.

### D-C — Build + publish + nightly cele2e run on the `builder` (Docker VM)

The `builder` is a **Docker-capable VM**, shared by celilo + lunacycle (the reason
the secrets are org-level). It does two jobs:

- **Release pipeline** (on merge): changesets publish + multi-arch `.deb` +
  `apt_publish`, **each build in a fresh container**.
- **cele2e nightly** (scheduled): the full Docker-compose simulation suite.

Two reasons it's Docker, not host-mode:
1. **Hermetic builds for correctness.** Building celilo on a long-lived mutable host
   accrues a global celilo, stale `node_modules`, an npm cache, last build's
   artifacts — "which `celilo-cli` am I building *with*?". A fresh container per build
   is a clean room; a whole class of "works-on-the-builder" bugs never happens.
2. **cele2e needs Docker** (its 15-container topology), and multi-tenant isolation
   (celilo vs lunacycle jobs) wants per-job containers too.

Secrets (`NPM_TOKEN` + `CELILO_PUBLISH_TOKEN` + `APT_UPLOAD_TOKEN`) live as **org
secrets** and never touch the `light` PR-validation runner. The VM substrate is
celilo-provisioned via a **new `vm` infrastructure type** (Open items) — a real
kernel, because Docker (especially cele2e) doesn't want to live in an LXC.

### D-D — celilo-mgr deploys only; the release manifest is the contract

celilo-mgr (its own dedicated 10-net) **polls forge releases** (outbound; no
inbound webhook, no new attack surface). It reads the manifest and routes deploy
by *what changed* (`project_celilo_release_rollout_chain`):
- `cli@X` → `apt update && apt upgrade celilo` (+ apply migration; ISS-0100).
- `capabilities@Y` → the manifest names the consuming modules → `module update` +
  redeploy each (a module runs the capability code it *bundles* — ISS-0104).
- `module@Z` → `module update` + `module deploy`.
Then **verify by real signal** (dig the resolver / curl the header), never "it ran".
celilo-mgr **builds nothing** — it only consumes what the forge published.

## Phases (revised)

- **Phase 0 — Toolchain (`light`). ✅ SHIPPED.**
- **Phase 1 — Validation CI (`light`, PR). ✅ SHIPPED** — required check on `main`.
- **Phase 2 — `builder` (Docker VM) + changesets release pipeline (in progress).**
  Changesets adopted ✅ (D-A); org secrets provisioned ✅. **Prerequisite:** the
  **`vm` infra-type** (Open items) so celilo can provision the builder VM. Then:
  Docker on the VM; the merge-to-`main` release workflow (version + publish +
  multi-arch `.deb` + `apt_publish` + cut release) + nightly cele2e.
- **Phase 3 — celilo-mgr release-poller → deploy.** Timer/subscription polls forge
  releases → routes deploy (D-D) → verify. Build-free.

## Secret model (all on the `builder` profile, never `light`)

| Secret | Used by | Notes |
|---|---|---|
| `NPM_TOKEN` | publish job | publish `@celilo/*` to real npm |
| `CELILO_PUBLISH_TOKEN` | publish job | registry publish, via **env (resolution #2)** — never opens a DB |
| apt-repo upload token | `.deb` publish | `apt_publish` → `apt.celilo.computer` |

`light`/validation needs none of these — the reason it shipped first.

## Open items

- **`vm` infrastructure type (NEW celilo capability — prerequisite for the builder).**
  Proxmox VM provisioning: a VM terraform template + a `vm` infra-type in
  `requires.system` + a generator cloud-init path (DNS + the IPAM IP via cloud-init,
  not the LXC network block) + infrastructure-selection. **Gets its own design doc**
  (`apps/celilo/designs/VM_INFRA_TYPE.md`); the builder is its first consumer.
- **Multi-arch `.deb` (ISS-0119) — NEEDED**, not sidestepped. The forge build job
  produces amd64 + arm64 (or `Architecture: all`). Gates the `cli` deploy path;
  module-only releases can flow end-to-end first.
- **Changesets migration** — adopt config, teach the PR flow, retire
  `scripts/publish.ts` (carry its gates into the publish job).
- **`builder` profile build** — Docker on the runner + egress allow-list.
- **Always-alpha future** — unlocks once lunacycle-e2e-in-CI gates promotion (D-B).

## Critical files

- `modules/forgejo-runner/` — add the `builder` (Docker) profile (Phase 2 / D-C)
- `.forgejo/workflows/` — `ci.yml` (validation ✅), `release.yml` (merge → publish)
- `.changeset/` — changesets config + per-PR changesets (D-A)
- `scripts/publish.ts` — to be retired into the publish job
- celilo-mgr release-poller (Phase 3 / D-D) — TBD location
- `v2/issues/ISS-0119-cross-platform-deb-builds.yaml` — gates the `.deb` path
