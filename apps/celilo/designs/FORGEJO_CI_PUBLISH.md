# Forgejo CI/CD — from `/ship-alpha` skill to a self-hosted action

> **Status:** Reviewed — first-pass comments resolved (2026-06-15). Decisions
> below are settled; further markup welcome.

## Context

FORGEJO_RUNNER Phase C shipped a live self-hosted runner (`celilo-light-1`,
dmz, host-mode `light`) that registers against `git.celilo.computer` and
executes jobs (proven: a smoke workflow ran green). Now we want celilo to
**build and publish itself** through that runner — turning the laptop-only
`bun run publish` flow (driven by `/ship-alpha` + `/celilo-release`) into a
Forgejo action.

The catch surfaced immediately: the `light` runner host has **only `git` +
`curl`** — no `node`, `bun`, `npm`, `docker`, `mise`. It can run pure-shell
steps and nothing else. So "publish as an action" is three stacked problems —
**toolchain**, then **validation**, then **publish** — and publish is the
hardest. This doc sequences them.

## Current state

- **Publish tool:** `bun run publish` (driver `scripts/publish.ts`), wrapped by
  the `/ship-alpha` skill. **Interactive** (prompts to confirm, release-touch,
  bump versions), needs **npm auth** (publish `@celilo/*` to real npm) + the
  **celilo registry** auth, refuses a dirty tree, and embodies **human
  judgment** — semver bumps are the operator's call; alpha-during-iteration,
  promote-to-`X.Y.Z`-only-after-consumer-e2e-green (`feedback_alpha_publishes`).
- **Release chain:** publish → `.deb` → `apt_publish` → `apt upgrade` →
  `module update`/`deploy` → verify (`/celilo-release`). Publish is **stage 1**.
- **Build-bus vision** (`project_build_bus_vision`): a published build drives
  downstream — build the `.deb`, `apt_publish`, deploy, verify.
- **Runner:** `light`/`native:host`, labels `[native]`, **x86_64**, Ubuntu
  22.04, in the dmz with allow-listed egress (supply-chain containment, Dec. 6).

## Decisions (settled)

### D1 — Toolchain: minimal `mise` base; repos bring their own tools

The `forgejo-runner` role installs **`mise` + `build-essential`** (git/curl are
already present) — and nothing else. **Each repo declares its own toolchain in
its `.mise.toml`**, which `mise` honors after checkout.

Why this over the earlier "`apt install celilo`" idea:
- **No straight-jacket / no coupling.** celilo's repo pins `bun = "1.3.3"`;
  lunacycle pins its own; a future repo pins node/python/go. The runner doesn't
  decide for any maintainer.
- **celilo CI still gets byte-identical bun** — because *celilo's own
  `.mise.toml`* pins it, not because the runner forces it. Reproducibility
  without coupling.
- **Multi-arch, no `.deb` dependency.** `mise` is apt-installable on amd64 and
  arm64. `apt install celilo` would have needed an **amd64 celilo `.deb` we
  don't build** (the runner is x86_64; every celilo `.deb` is arm64) — see
  **ISS-0119**. mise sidesteps it entirely.
- **No PATH hacks.** mise activates per-job shell — no global `bun` symlink, no
  running jobs as the celilo user.
- **node:** neither provided nor forbidden — a job that wants node lists it in
  its `.mise.toml` (mise installs node too). No JS-action straight-jacket.

*Rejected: `apt install celilo`* — couples CI to celilo's pinned bun, drags the
celilo-user + `/var/celilo` postinst onto a CI box, and needs an unbuilt amd64
`.deb` (ISS-0119).

### D2 — Validation action first, publish second

The first action is the validation gates: `mise install` (per repo `.mise.toml`)
→ `bun install` → `bun test` → `biome check src/` → `tsc --noEmit`. **No secrets,
no write-back, no prod risk**, it enforces the zero-tolerance gates
automatically, and it *proves the runner runs real bun jobs* before we ever hand
it a publish token.

### D3 — Publish action: `workflow_dispatch`, alpha-gated, non-interactive

Publish is **manually triggered** (`workflow_dispatch`, operator picks the
version) — never `on: push` — preserving the semver human-gate. It runs
`bun run publish` **non-interactively** (`--yes`), **alpha by default**, never
auto-`@latest`. Secrets (npm token, registry auth) are **Forgejo org secrets**,
narrowly scoped, exposed only to this trusted workflow. The laptop `/ship-alpha`
path stays as the escape hatch.

**Write-back: in-action** (settled). Publish does `release-touch` (the
`# released:` marker) and may bump versions; the runner pushes that commit with
a scoped git write token, tagged `[skip ci]` to avoid a trigger loop.

With mise, the job's toolchain is already per-job isolated, so publish does
**not** need its own container image for toolchain reasons. (True process
isolation, if ever wanted, is the builder profile — D5.)

### D4 — Downstream on celilo-mgr; celilo-mgr **polls** the forge

The action ends at **publish** (which leaves a release/tag/package the forge
records). celilo-mgr — on its own **dedicated 10-net** — does *not* receive a
push from the dmz runner or forge. Instead it **polls the forge** for new
published versions (outbound, the direction that already works), then runs the
`.deb` / `apt_publish` / `deploy` / `verify` chain locally.

Polling is chosen specifically because it **opens no new inbound attack
surface**. A forge→celilo-mgr webhook would require celilo-mgr to expose an
ingress reachable from the dmz — rejected. (This supersedes the webhook path
sketched in the apt-package design D8.)

### D5 — Builder/Docker profile: deferred

Host-mode + mise already gives per-job toolchains without Docker. The `builder`
profile (Docker → container/image jobs, "publish in its own image") is
**deferred** until a job genuinely needs isolation (cele2e, or running untrusted
PR code), because Docker reintroduces image-pull egress + a supply-chain surface
that the light/dmz/allow-listed design deliberately avoids. Revisit when that
need is concrete.

## Implementation plan (phased)

**Phase 0 — Toolchain (role change).** `forgejo-runner` role: `apt install mise
build-essential` (+ `dpkg-dev`/`nfpm` for the later `.deb` job). No celilo
install, no bun symlink. Bump `forgejo-runner` version. e2e asserts `mise` is
present and a `mise install` against a sample `.mise.toml` materializes bun.

**Phase 1 — Validation workflow.** `.forgejo/workflows/ci.yml` on `celilo/celilo`
(and lunacycle): `runs-on: native`, `mise install` → `bun install` → `bun test`
→ `biome check src/` → `tsc --noEmit`. `on: [push, pull_request]`.

**Phase 2 — Publish workflow.** `publish.yml`, `on: workflow_dispatch`
(`version`/`alpha` inputs). Injects npm + registry secrets. Runs
`bun run publish --yes <args>`, does the in-action write-back, leaves a forge
release/package marker.

**Phase 3 — celilo-mgr polling subscriber.** Polls the forge for new published
versions → runs the `.deb` / `apt_publish` / `deploy` / `verify` chain (the
`/celilo-release` middle). **Blocked on ISS-0119** for the `.deb` step: the
runner is x86_64 and we only build arm64 today, so multi-arch (or
`Architecture: all`) must land first.

## Secret model

| Secret | Scope | Used by | Notes |
|---|---|---|---|
| `NPM_TOKEN` | org, publish workflow only | Phase 2 | automation token, publish rights to `@celilo/*`; supply-chain-sensitive (why the runner is dmz + egress-allow-listed) |
| celilo registry auth | org, publish workflow only | Phase 2 | publish modules to `celilo.computer/registry` |
| git write token | publish workflow only | Phase 2 | release-touch/version write-back; scoped; `[skip ci]` |

Validation (Phase 1) needs **none** of these — the reason it goes first.

## Testing strategy

- cele2e `forgejo-deploy` already deploys the runner; after Phase 0 it asserts
  `mise` is present and `mise install` yields bun on the host.
- Phase 1 validation is proven on the **live** runner against real
  `celilo/celilo` — no heavy e2e fixture-repo needed (decided: live proof is
  enough; keep the e2e light).
- Phase 2 publish is dispatch-only + secret-bearing — verified live (alpha),
  not in e2e.

## Scope

Both **`celilo/celilo`** and **lunacycle** (shared org runner pool). Each brings
its own `.mise.toml`, which is exactly why the mise base (D1) over a celilo-bound
toolchain matters.

## Cross-cutting dependency

- **ISS-0119** (multi-arch `.deb` builds) gates Phase 3's `.deb` step.

## Follow-ups (not blocking)

- D5 builder-profile trigger — revisit when a job needs true isolation.
- lunacycle onboarding specifics (its `.mise.toml`, which workflows).
- mise version pin for the role.

## Critical files

- `modules/forgejo-runner/ansible/roles/.../tasks/main.yml` — Phase 0 (mise +
  build-essential)
- `modules/forgejo-runner/manifest.yml` — version bump
- `.forgejo/workflows/ci.yml` (validation), `publish.yml` (publish) — on
  `celilo/celilo` (+ lunacycle)
- celilo-mgr forge-polling subscriber (Phase 3) — TBD location
- `v2/issues/ISS-0119-cross-platform-deb-builds.yaml` — gates the `.deb` step
