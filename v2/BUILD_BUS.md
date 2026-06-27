# Build Bus — forge-driven CI → registry → poll-CD

## Status

**Reworked draft. 2026-06-20.** Supersedes the original 2026-05-12 webhook-relay
draft. That design predated Forgejo being online; now that there's a central
forge + CI runners + a module registry, the cross-machine **webhook relay** is
no longer needed for the core fix-propagation flow — a **poll** does it more
simply and with a better security posture. The webhook relay is demoted to
"considered & rejected" (below). The original "celilo as event flow" mental model
survives; the plumbing gets much smaller.

## Context

A fix to an app (lunacycle) or to celilo itself used to crawl through a chain of
manual steps across three machines — `bun run publish`, then on celilo-mgr
`module update` + `deploy`, then on the build box `bun install` + e2e + republish.
Every "manual" step is a place a fix stops moving. The build bus makes that flow
autonomous.

Now that Forgejo + forgejo-runner + celilo-registry are live, the flow has a
natural spine: **the forge is where changes land and CI runs; the registry is
where built artifacts land; celilo-mgr pulls from the registry.**

## The model

```
PR merged  →  Forgejo CI (test → build → publish .netapp)  →  celilo-registry
                                                                    │
celilo-mgr  ──(timer-driven poll)──>  sees a newer version  ────────┘
            →  pull .netapp  →  module upgrade (posture-gated)  →  verify
```

There is exactly **one pipeline** to build well: *PR merged → CI → publish →
poll → deploy.* (Propagating an upstream-dependency change to downstream apps —
the old "build-box subscriber" — is **out of scope** for this work.)

## The pipeline

### CI side — Forgejo (per app repo)

0. **PR opened** → CI stage: biome, typecheck, unit tests (same shape as the
   celilo repo's own `ci.yml` validate, on the runner).
1. **PR merged.**
2. **e2e** on the Docker `builder` runner (ISS-0129), when the suite fits a
   reasonable budget; otherwise behind a label / schedule.
3. **Version + changelog** — the app's CI bumps its version and writes its
   changelog (changesets, if the app uses them — see below; entirely the app's
   concern).
4. **Build the `.netapp`** (`celilo module package`).
5. **Publish to celilo-registry** with a **per-repo, package-scoped token** (see
   "CI publish auth").

### CD side — celilo-mgr (poll, not webhook)

6. **Poll** — a timer-driven job on celilo-mgr checks the registry for newer
   versions of every module that is `INSTALLED`/`VERIFIED` **and opted into
   auto-upgrade**. Driven off the existing dispatcher + `timer.tick` (ISS-0086),
   not a new daemon. Interval configurable; default ~5–15 min. The registry
   already serves a sparse index, so the check is cheap.
7. **Pull** the new `.netapp`.
8. **`celilo module upgrade <name>`** — the single CD verb (below): refresh the
   def, gate backup by **deploy posture**, deploy (idempotent), then **verify**.

## `celilo module upgrade <name>` — the CD verb

`deploy` is already idempotent, so no *new* deploy mechanism is needed. But the
poll job — and an operator doing a manual update — wants **one verb** that does
the right sequence and gates the safety steps:

```
module upgrade <name> = module update <name>     # refresh def from registry
                      → [backup]                 # gated by deploy posture (below)
                      → module deploy <name>      # idempotent
                      → verify                    # the module's existing health/verify hook
```

One verb because the poll job (and operators) call **one** thing, it reads
honestly in logs ("upgrading lunacycle 1.0.1 → 1.0.2"), and it's the natural
place to gate the pre-deploy backup + assert the post-deploy verify (modules
already run health/verify hooks on deploy; `upgrade` surfaces it).

## Deploy posture — fast vs. safe (derived, not flagged)

The upgrade is CI-driven, so no operator is present to pass `--no-backup`. The
posture is **derived automatically from the version delta**, with overrides:

- **Default — semver delta of installed → new version (celilo computes this from
  the version NUMBERS, reading neither changesets nor tags):**
  - **revision-only (`+N`) or `patch`** → **fast** (skip backup + extended verify).
  - **`minor` / `major`** → **safe** (backup + full verify gate).

  (`+N` is celilo's own registry build-revision, e.g. `1.0.1+28`; it's not a
  changeset concept. Changesets only ever emit major/minor/patch, which is all
  the default needs.)

- **Per-release override** — the app's CI may stamp `deploy_posture: fast | safe`
  into the `.netapp` release metadata (`release.json`). celilo reads that field;
  *how* the app decides it is app-side (a 🐰/🐢 marker in the PR's changeset is a
  nice convention, but celilo only ever sees the resulting metadata field — so it
  stays orthogonal to changesets, and apps that don't use changesets still work).

- **Per-module policy** — `upgrade_policy: by-semver (default) | always-safe |
  always-fast`, a **manifest default the operator can override via config**.
  `always-safe` is a **hard floor**: a per-release `fast` can never skip the
  backup on a module the operator pinned safe.

**Precedence:** module `always-safe` (floor) → per-release `deploy_posture` →
semver-delta default. Backup is cheap, so "safe" is the conservative bias.

## Auto-upgrade opt-in

The poll does **not** auto-upgrade every installed module — a production module
shouldn't move without the operator choosing it. `auto_upgrade` is a **manifest
default** (a module ships with a sensible default) **overridable per-instance via
config** (`celilo module config set <m> auto_upgrade true|false`). The poll only
acts on modules where it resolves true.

## Versioning & changelog — the app's concern

Changesets (or any versioning scheme) are **entirely the app's CI's business**,
not celilo's and not the forge's. celilo's CD side only reads **version numbers**
off the registry — it never parses changesets. If an app wants a "what's new"
button (lunacycle does), its **own build** embeds its changelog into the app
code; that just rides inside the `.netapp` as part of the built app. celilo
publishes whatever version the app produced and carries the artifact — nothing
special, no changeset awareness.

## CI publish auth — "register my app with the forge"

How does the forge job in step 5 get a token to publish to celilo-registry? This
is celilo↔forge integration — exactly celilo's job — and it's a **capability
call**, not framework magic.

### The capability call

The forge module provides a **`source_forge`** capability. (Named `source_forge`,
not `source_forge` — celilo is eyeing a future move from git toward jujutsu, so the
capability shouldn't bake "git" into its name.) An app that's hosted on the
celilo-managed forge **`requires: capabilities: [source_forge]`** and, in a
deploy hook, calls it to register the repo:

```yaml
# in modules/lunacycle/manifest.yml
source_forge:
  repo: celilo/lunacycle    # repo path on the celilo-managed forge
  publishes: lunacycle      # the registry package this repo may publish (scope)
requires:
  capabilities:
    - source_forge
```

The small `source_forge:` manifest block holds the **static facts** (repo path,
publish scope); the deploy **hook** reads them and makes the imperative call —
e.g. `source_forge.registerRepo({ repo, publishes })`. (A capability call, not a
declarative "celilo ensures" field — it's an action at deploy time, which fits
"set a secret" far better than a passive manifest field.)

### What `registerRepo` does

- **The main thing: set `CELILO_PUBLISH_TOKEN` as the repo's Forgejo Actions
  secret** — a package-scoped publish token (below). Workflows then
  `celilo module publish --token ${{ secrets.CELILO_PUBLISH_TOKEN }}`.
- Verify/configure the repo to a **standard shape** — branch protection, required
  CI checks. (celilo does **not** commit anything to the app repo — no
  `.forgejo/workflows` is written by celilo; the app owns its own workflows.
  `registerRepo` only configures repo *settings* + the secret.)

### The token — scoped, per-repo, reconciled

- **Per-repo, least-privilege — NO org-wide god-token.** An org-level token lets
  any repo's CI publish any module; a compromised runner ships a backdoored
  module. Each registered repo gets its **own token, scoped to the package(s) it
  publishes** (lunacycle's CI can publish only `lunacycle`, never `caddy`).
- **celilo-registry mints + validates the scoped token** (Option A). The
  `registry_publish` capability mints a token scoped to a package-pattern;
  celilo-registry already has `publish_tokens`, so per-package scoping is the
  enhancement.
- **Idempotent / reconciled** — an aspect ensures the repo's secret holds a
  current valid scoped token; rotation = re-mint + re-set.

> **Decided:** Option A (registry-native scoped tokens) for v1. Option B —
> issuing the publish credential from **Authentik** (service-account / OAuth2
> client-credentials, registry validates via OIDC) to unify the identity plane —
> is deferred to **[[ISS-0137]]**. The `registry_publish` capability is the seam:
> its implementation can switch A → Authentik later without changing the
> `registerRepo` call.

## Local event bus stays local (unchanged)

- **Local event bus** (per machine, SQLite, `@celilo/event-bus`) — modules on a
  machine emit/consume local events; the dispatcher + timer drive the poll job.
- There is **no cross-machine event bus.** "Cross-machine events" are now just:
  the forge runs CI, the registry holds artifacts, and celilo-mgr polls. No
  network event layer to build.

## Considered & rejected — the cross-machine webhook relay

The original design's centerpiece — publishers fan out **HMAC-signed webhooks**
to a **subscriber switchboard** in the registry, with replay protection, an
inbound webhook daemon on every node, and a 6-phase rollout — is **rejected** in
favor of the poll:

- **Poll needs no inbound port** on celilo-mgr and **no signing/replay infra** —
  celilo-mgr pulls; better security posture, far less code.
- It **reuses** the dispatcher/timer + the registry sparse index + `module
  update`/`deploy` that already exist.
- Latency (a few minutes vs. instant) is irrelevant for fix-propagation.

If a future need genuinely requires push (sub-minute propagation, or events the
registry can't represent), the relay can be revisited — but not for this flow.

## Implementation phases

> **Status — shipped to the live fleet (2026-06-23).** celilo-mgr runs cli 0.6.0
> + capabilities 0.5.0; all six build-bus modules (forgejo, celilo-registry,
> forgejo-runner, forgejo-builder, source-forge-probe, celilo-mgmt) are VERIFIED;
> the celilo-bot forge token was re-minted with `write:repository`; the
> registry-poll CD job is wired (`celilo-mgmt.registry-poll → timer.tick.15m →
> celilo module upgrade`). Proven in e2e: `registry-pipeline` (scoped tokens) +
> `forgejo-deploy` (registerRepo), both green.
>
> **Phase 4 tail — lunacycle deployed, register-forge live (2026-06-23).**
> lunacycle@1.0.1+4 is deployed and its `register-forge` hook has run in prod:
> `registry_publish.mintScopedToken` + `source_forge.registerRepo` set the scoped
> `CELILO_PUBLISH_TOKEN` Actions secret + branch protection on `celilo/lunacycle`
> (verified — main `protected:true`). So the capability chain works end-to-end in
> prod. **Still open before the fully hands-off merge → publish → poll → fleet
> loop:** the **builder VM** (ISS-0129) for the release e2e job, and a standing
> answer for the app-CD stale-manifest gate (ISS-0149) so `release.yml`'s publish
> runs unattended.

1. ✅ **`celilo module upgrade` verb** (ISS-0138 — resolved) — `update → [backup,
   posture-gated] → deploy → verify`. The **posture classifier**
   (`services/deploy-posture.ts`: version-delta → fast/safe, with the
   per-release-metadata + per-module-policy overrides). Live on celilo-mgr.
2. ✅ **Registry-poll CD job** (ISS-0139 — resolved) — `module upgrade` with NO
   name polls the registry and upgrades every INSTALLED module that opted into
   `auto_upgrade` and has a newer version. **Wired + live:** the
   `celilo-mgmt.registry-poll` subscription fires it on `timer.tick.15m`. Finer
   per-install gating is ISS-0142 (open).
3. ✅ **CI publish auth** (ISS-0140 — resolved) — `source_forge.registerRepo`
   (sets the repo's `CELILO_PUBLISH_TOKEN` Actions secret + branch protection) +
   the `registry_publish` capability (registry-native scoped-token mint/revoke) +
   the registry-server scope enforcement. `git_forge → source_forge` rename
   complete; the live forge token carries `write:repository`.
4. **App CI workflow reference** (ISS-0141 — in-progress) — ✅ shipped: the
   reference workflows ([`reference/forgejo-workflows/`](./reference/forgejo-workflows/),
   git-native + mise) + [APP_CI_REFERENCE.md](./APP_CI_REFERENCE.md), and
   lunacycle's Phase-4 wiring (manifest `source_forge`/`registry_publish` + the
   `register-forge` hook + workflows) is merged, with lunacycle CI green. ✅
   **lunacycle deployed (1.0.1+4)** — `register-forge` ran in prod, provisioning
   the scoped `CELILO_PUBLISH_TOKEN` + branch protection on `celilo/lunacycle`.
   *Remaining for the hands-off loop:* the builder VM (ISS-0129) for the release
   e2e job + the app-CD stale-manifest answer (ISS-0149).
5. **Close-out** — ✅ Option B (Authentik-issued tokens) filed as ISS-0137 (open).

## Testing strategy

- **Unit:** the posture classifier (version-delta → fast/safe + override
  precedence); the "is there a newer version" poll predicate; the `module
  upgrade` sequence ordering + the backup gate; scoped-token match logic.
- **Integration:** poll against a registry with a seeded newer version → asserts
  `module upgrade` fires with the right posture; `registerRepo` sets the secret +
  the scoped token publishes (against a registry-sim).
- **E2E (simulated internet):** deploy lunacycle + celilo-mgr; publish a new
  lunacycle `.netapp`; assert celilo-mgr's poll picks it up, applies the posture,
  upgrades, and `lunacycle.net` serves the new version.

## Open questions

- **Poll interval + jitter** — one global default, or per-module? Jitter to
  avoid a thundering herd against the registry.
- **Upgrade concurrency** — N updates at once: upgrade serially
  (dependency-ordered, safer) or in parallel? Lean serial, dependency-ordered.
- **Rollback** — on a failed post-deploy verify, auto-restore the pre-deploy
  backup, or stop and alert? Lean: stop + alert (don't auto-thrash); the backup
  is there for a manual `celilo restore`.

## Related

- [[v2/PUBLILO_CLI.md]] — `celilo publish` / `module package` are the CI emit-point.
- [[v2/CI_PIPELINE.md]] — the celilo repo's own forge CI; the app workflow mirrors it.
- [[v2/PROXMOX_CAPACITY_AND_LIFECYCLE.md]] — the builder VM (ISS-0129) that runs
  app e2e/build.
- [[v2/MANAGEMENT_AS_NETAPP.md]] — under this rework, celilo-mgmt self-update is
  just "celilo-mgmt is another module the poll upgrades."
- [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] — dist-tag filtering: the poll must
  respect dist-tags (don't auto-upgrade prod to an alpha).
