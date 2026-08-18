---
name: celilo-release
description: Ship a committed celilo change all the way to the live fleet — drive the release.yml CI pipeline (npm + module registry + .deb + apt) then land it on celilo-mgr and verify, with the delivery-chain freshness gates baked in. Use when the user wants a fix to actually reach prod/celilo-mgr ("roll this to the fleet", "ship X to prod", "release and deploy", "do the prod rollout", "/celilo-release"). Owns the two-dispatch changesets dance, the "what changed → what must ship" decision, and the on-server redeploy handoff to /celilo-deploy.
user-invocable: true
allowed-tools:
  - mcp__celilo__*
  - mcp__gitea__*
  - ToolSearch
  - Read
  - AskUserQuestion
  - Bash
---

# /celilo-release — ship a change to the live fleet, end to end

Takes a **committed** change and drives it all the way to running on
celilo-mgr, narrated like an operator wants to watch it (clean numbered
stages, time estimates, real-signal verification).

## ⚠️ CI publishes. You land it on the fleet.

**The publish runs in CI — `.forgejo/workflows/release.yml` — not on your
machine.** It holds the ONLY copy of the credentials a release needs:
`NPM_TOKEN`, `CELILO_PUBLISH_TOKEN`, `APT_UPLOAD_TOKEN`, `RELEASE_PAT` are
org-level secrets that exist nowhere else. A local publish needs tokens the
operator's machine may not have at all, and hand-curling the production apt
endpoint with a scavenged bearer token is not a release procedure.

That workflow does **everything up to the artifact being available**: npm
workspace packages, the celilo module registry, `changeset tag`, the arm64
`.deb`, the POST to `apt.celilo.computer`, and the Forgejo release. Stages
[1–3] below are how you drive it.

**CI cannot reach celilo-mgr.** Stages [4–6] — apt upgrade, `module update` /
`module deploy`, verify-by-real-signal — are yours, through the
`mcp__celilo__*` tools. That split is the whole skill: *CI ships the
artifacts, you land them on the fleet and prove they work.*

§0 below — **what changed → what must ship** — is orthogonal to where the
publish runs, and is still the part that saves the most time. Read it first.
Getting that decision wrong is the #1 time-waster (we once republished +
redeployed caddy and the fix still didn't land because the change lived in a
*bundled* dep, modules run their bundled copy, celilo#173).

A local publish path still exists as an **escape hatch** — see
[§3 — Fallback](#3--fallback-local-publish-when-ci-cant-run). It is not the
default.

> **This pipeline is mid-migration — expect friction, and re-read it.** #383 is
> open: the publish path is **not idempotent** (a re-run republishes all 21
> modules burning a `+N` each, and apt 500s on a duplicate version), and the
> version phase is **not** auto-triggered yet — which is exactly why the
> two-dispatch dance below exists and why a failed run is not safely retried by
> re-firing. Treat this section as describing a transitional state: before
> documenting or relying on a detail, check it against
> `.forgejo/workflows/release.yml` on **current `origin/main`**, not against
> this file. Last verified against `d669afff` (2026-08-18); #383 confirmed
> still open on that date.

---

## §0 — The decision: what changed → what must ship (read FIRST)

celilo code lives in layers, and each layer reaches the fleet by a
different path. Identify which layer your change touched, then ship
exactly that path — no more, no less.

| Change is in… | Reaches the fleet via… | Path |
|---|---|---|
| **A module's OWN script** (`modules/<m>/scripts/*.ts`, e.g. caddy `setup-network.ts`, technitium `on-system-event.ts`) | republish that module → `module update` (sweep) → `module deploy <m>` | publish-module → redeploy. **No cli / .deb.** The hook runs from celilo-mgr's refreshed module def. |
| **`@celilo/capabilities`** (capability *implementation* — `createPublicWeb`, `generateStaticBlock`, `upload_static_assets`, firewall/idp logic) | bump+publish capabilities → **republish EVERY module that bundles it** → redeploy those modules | publish-cap → **republish-consumers** → redeploy. ⚠️ A module runs the capability code it BUNDLES (`scripts/node_modules/@celilo/capabilities`), not the main install — so republishing the module is mandatory, and the bundle must be refreshed first (modules run their bundled copy, celilo#173, now gated in `module publish`). |
| **`@celilo/cli`** (`apps/celilo/src/**` — deploy pipeline, capability-loader, the dispatcher/bridge wiring) | bump+publish cli → build `.deb` → apt_publish → apt upgrade on celilo-mgr | publish-cli → **.deb → apt → apt upgrade**. Modules only if they also changed. |
| **A DB migration** (`apps/celilo/src/db/drizzle/*`) | ships with the cli, but the apt postinst does NOT auto-apply it (celilo#169) | after apt upgrade, **verify/apply migrations** on celilo-mgr before deploys. |

**The standing dispatcher runs module hooks from celilo-mgr's module
store**, NOT from the deployed container. So `on_system_event` /
`reconcile_routes` / capability backfills pick up a module's new code as
soon as `module update` refreshes the def — but capability-*implementation*
changes still need the module's bundle refreshed (the publish gate handles
this now; pre-gate modules need a `module publish` to re-bundle).

If unsure which layer, ask: *"which file did the fix actually change, and
who imports it at runtime?"* Then pick the narrowest path that delivers it.

> **Remote API note.** A change to the remote-API server/client
> (`apps/celilo/src/api/**`, `services/api-access.ts`, `remote-responder.ts`) is
> a `@celilo/cli` change — row "@celilo/cli" above (publish → .deb → apt upgrade).
> A change to the `celilo-api` account / sudoers / openssh provisioning is in the
> **deb postinst / conffiles** (`packaging/**`) — it ships with the .deb and takes
> effect on `apt upgrade` (the postinst re-runs). The apt-upgrade steps below need
> root SSH; `celilo --remote` (celilo-api, no shell) can't run them.

---

## §1 — The chain (announce each stage as `[n/N] … (~time)`)

Not every release needs every stage — §0 tells you which. Stages 1–3 (CI)
are the same for every release. Stage 4 is **cli changes only**. A
module-script fix is stages 1–3, 5, 6.

### ⚠️ release.yml does TWO INDEPENDENT things, and still needs TWO dispatches

`release.yml` is `workflow_dispatch`-only. ⚠️ **The reason is not the one the
old `TRIGGER:` comment gave** (reconcile changesets with manual alpha
publishing, celilo#215 — that drift is long gone). Push-to-main was *enabled* on
2026-08-14 (`bb41ccee`) and removed again on 2026-08-16 (`a2453cbd`) as the
operator's call: it started the repo's heaviest workflow on the single `docker`
builder for every merge, and regenerated the Version Packages PR under whatever
branch was being worked on, so an in-flight change had its base moving
constantly. Read `release.yml`'s `on:` block before arguing either way — it
carries a "read this before re-enabling" warning recording what manual-only
costs (21 changesets once accumulated unreleased).

Its first step, *Detect release state*, runs **`scripts/release-state.ts`**
(unit-tested in `release-state.test.ts` — read it rather than re-deriving the
logic) and asks **two independent questions**, and can answer yes to both:

| output | true when | what it drives |
|---|---|---|
| `should_version` | a changeset with **non-empty** frontmatter exists | `changeset version` + `sync-consumer-pins`, pushes `changeset-release/main`, opens a **"chore: version packages"** PR |
| `should_publish` | any npm package version or module manifest version is **absent from its registry** | npm + module registry + `changeset tag`, then `.deb` + apt + Forgejo release |

⚠️ **These are NOT two mutually exclusive modes.** They used to be, and this
skill said so — "version mode publishes nothing" was true until the modes were
decoupled (celilo#649) and is now wrong. A single run routinely does both.

That matters for reading a run, because of the ORDER: the version step runs
**first** and rewrites `apps/celilo/package.json`, so when both fire the publish
step ships the **bumped** versions. A run whose *Detect release state* logged
`main carries 0.21.0` can, and does, publish `@celilo/cli@0.22.0`. Do not read
the detect step's version as "what this run released" — read the publish step's
`✓ Published` lines.

One consequence worth knowing: after such a run, **npm is ahead of `main`**
until the version PR merges. That is expected, not a fault.

*(This asymmetry is what celilo#681 was: the .deb, the apt upload and the
release tag all keyed on the pre-bump version, so the fleet went one release
behind on every combined run, green throughout. The* Resolve delivery version
*step now decides after the publish and fails the run if the version it is about
to ship is not on npm or disagrees with the CHANGELOG the release notes come
from — `scripts/delivery-version.ts`.)*

The normal release is still **dispatch → a human merges the version PR →
dispatch AGAIN**: the second dispatch is what gets `main`'s own `package.json`
to the released version and cuts delivery for it. Because the push trigger is
off, *nothing happens automatically when that PR merges.* Forgetting the second
dispatch is the single easiest way to think you released and not have.

Empty changesets (`bunx changeset --empty`, what docs/CI/module-only PRs
carry) count as zero — so a **module-only or docs-only release needs no version
PR at all** and delivers on the FIRST dispatch. Know what you're in for before
you dispatch:

```bash
# Exactly what CI's "Detect release state" step runs — don't re-implement it.
bun scripts/release-state.ts
# should_version >0 changesets → this dispatch opens a version PR (and may publish too)
# should_publish → some npm package OR module manifest version is missing from its
#                  registry; the script names every stranded one.
```

`should_publish` covers **both** published surfaces, npm *and* the celilo module
registry. It used to ask only about npm, which made a module-only change
unpublishable in principle — `modules/*` are not npm workspace members, so no
module at any version could make `stranded` non-empty, the publish step was
skipped, and the run reported success (celilo#649).

**[1/6] Dispatch release.yml (~5–8 min).** `mcp__gitea__actions_run_write`,
method `dispatch_workflow`, owner `celilo`, repo `celilo`, workflow_id
`release.yml`, ref `main` → `{"message":"workflow dispatched"}`. Watch with
`mcp__gitea__actions_run_read` (`list_runs` / `get_run`). Report which mode
it landed in — the *Detect release state* step logs it.
- ⚠️ **A run's API `id` is NOT the number in its URL** (`/actions/runs/1351`
  is `get_run` id 1413). Never query by the URL number — you'll silently read
  a different run.
- **Read the logs — they are NOT auth-walled.** The MCP `list_jobs` /
  `list_run_jobs` methods 404, which reads like a wall; it is the wrong route.
  This works, unauthenticated, keyed on the **URL** number:
  ```bash
  curl -s https://git.celilo.computer/celilo/celilo/actions/runs/<urlnum>/jobs/0/attempt/1/logs | tail -40
  ```
  Never report a CI failure as un-diagnosable without trying this.

**[2/6] Merge the "chore: version packages" PR (human, ~1 min — often much
longer).** *Skip if [1/6] opened no version PR.* It bumps `package.json`
versions, writes CHANGELOGs, re-pins every consumer's `@celilo/*` (#399), and
regenerates `bun.lock` (#550 — `changeset version` never touches it, so every
release used to leave main's lockfile recording the previous versions, invisibly
and self-perpetuatingly, since `--frozen-lockfile` does not catch a workspace
package's own version field).
Review it and ask the operator to merge — **merging is theirs, not yours.**
Check its status with `mcp__gitea__pull_request_read` method `get_status`
(keys on the head SHA, one status per check — `list_runs` exposes neither
branch nor SHA, so it can't tell you which run is yours).

- ⚠️ **`mergeable: true` is git-mergeability, NOT checks.** Read
  `get_status`'s top-level `state`. On the 2026-07-31 version PR (#503) it was
  `mergeable: true` and `state: "failure"` simultaneously.
- ⚠️ **`npm-consumer-smoke` is the check that bites here, and it is not the
  failure release.yml's header documents.** That header describes checks not
  running *at all* on a `github.token` push (run 949 / #369) — which is why
  `RELEASE_PAT` exists. This is different: the check runs and **fails**. It
  fires on the version commit because its path filter matches
  `packages/*/package.json`, and it is a heavy Docker job (`build-infra` + a
  cele2e smoke test) on the builder, so it is the most fragile thing gating
  the merge. Observed red on #503 (run URL `/actions/runs/1383`, 3m14s) with
  every other check green — and the log said `Timeout waiting for caddy
  target-setup after 60000ms`, i.e. a container that never came up, not a
  regression in the version bump. That is the saturated-Docker-builder
  signature ([[reference_cele2e_docker_saturation]]). **Read the log** (route
  in [1/6]) before calling it either way: it is a smoke tripwire on the
  consumer path, so a real failure there is real — but a timeout is usually
  the builder. Surface it to the operator; the merge decision is theirs.
- **Don't re-dispatch release.yml to "retry" while this PR is open** — see
  [3/6].

**[3/6] Dispatch release.yml AGAIN — AFTER the merge (~8–12 min).** *Skip if
[1/6] already published.* With the version PR merged there are no non-empty changesets
left, so this run publishes: `bun run publish --yes --allow-stale` (npm
workspace packages **and** the module registry), `changeset tag`, arm64
`.deb` (mise + pinned nfpm, `CELILO_EPOCH=1`), POST to
`apt.celilo.computer/-/publish`, and a Forgejo release cut from the top
CHANGELOG entry.
- A **re-run guard** queries the forge for tag `v<version>` and skips
  .deb/apt/release if it already exists (#443) — so a module-only release
  doesn't red-fail those steps after npm had already shipped. It keys on the
  *Resolve delivery version* output, never on a re-read of `package.json`.
- ⚠️ **That guard always runs, and must.** It asks the DELIVERY question ("is
  main's cli version already released?"), which is independent of whether npm
  needed a publish this time. Gating it on `should_publish` is what stranded the
  fleet: once npm caught up the flag went false, the .deb could never be built
  again no matter how often release was dispatched, and apt sat on `1:0.15.0`
  while npm served `0.16.1` (`abc4a96f` — build the .deb when *apt* is behind,
  not when npm is).
- Verify by artifact, not by green: the tag `v<version>` exists, the Forgejo
  release is there, and (for a cli change) the new version is fetchable from
  the apt repo. A green run whose guard skipped the .deb has still shipped
  no cli.
- ⚠️ **A re-dispatch is not a free retry.** #383 records why a re-run at an
  unchanged version is unsafe: `executeModulePublish` republishes **every**
  module and burns a `+N` build revision each, and
  `apt.celilo.computer/-/publish` returns HTTP 500 on a duplicate version *by
  design*. After a failed run, read the log and establish which steps already
  succeeded before firing again — a run that died in Checkout published
  nothing and is safe to re-fire; one that died after `bun run publish` is
  not.
- ⚠️ **The `Checkout` step fails intermittently on the builder, and
  `--network host` does NOT protect you.** Both release dispatches on
  2026-07-31 (URLs `/actions/runs/1384` and `/1389`) died identically after
  ~135s:
  ```
  fatal: unable to access 'https://git.celilo.computer/celilo/celilo.git/':
  Failed to connect to git.celilo.computer port 443 after 135504 ms
  ```
  Nothing had published, so the run is safe to re-fire — but **do not re-fire
  before finding the cause.** The job declares `options: --network host` and the
  Forgejo runner *ignores it*: the job's own log shows a per-task bridge
  network, so the ce-l3j timeout that line was added to fix was never actually
  fixed (#539). It went dormant and recurred for four hours the moment a
  **leaked cele2e stack claimed the real dmz subnet**, blackholing bridge
  traffic to the forge. So on a Checkout timeout: look for orphaned
  `celilo-e2e-*` networks on the builder (`cele2e doctor`, `docker network ls`)
  and for whatever else is loading it, rather than reading it as a flake and
  re-firing blind.

**[4/6] apt upgrade on celilo-mgr (~1–2 min) — ONLY for a cli change.**
`celilo_apt_upgrade` — one op: it upgrades the celilo packages **and applies
pending DB migrations**, so the celilo#169 "the postinst won't auto-apply"
caveat does not bite on this path. No `sudo apt-get` by hand. Confirm the
result afterwards (`celilo_status` / the version in `celilo_module_list`)
rather than assuming — "it ran" is not verification.

**[5/6] Refresh defs + redeploy (~3–5 min/module).** On celilo-mgr:
`celilo_module_update` (registry sweep — refreshes ALL defs,
auto-applies non-breaking). Then `module deploy <id>` for each module §0
says needs it, **in dependency order** (provider before consumer; e.g.
technitium before caddy). Hand off to `/celilo-deploy` for the per-deploy
UX. A `module deploy` over SSH with `</dev/null` may error at
`aspect.required.*` (no responder) — but the module still reaches VERIFIED
(the aspect fires at the END, after the real work); clear it with
`events reply <id> true` or a responder if you want it clean.

**[6/6] Verify by the REAL signal (~30s).** Never "it ran" — assert the
thing the change was supposed to do, from a vantage that can SEE a
regression:
- DNS: `dig +short @<resolver> <fqdn>` returns the expected IP (not
  reachability — a vantage that routes to the wrong IP hides the bug).
- HTTP/headers: `curl -skD- <url>` shows the expected header/body.
- `module status <id>` is VERIFIED. End with plain pass/fail + what's live.

---

## §2 — Hard rules

- **Decide the layer first (§0).** Ship the narrowest correct path. A
  module-script fix does NOT need a `.deb`; a capability fix DOES need
  every consuming module republished (bundle, not just npm).
- **Verify by real signal (§6), never "it ran."** Assert the resolved IP /
  the header / the rendered config — from a vantage that can see a
  regression.
- **Freshness gates are load-bearing** — stale `bun.lock` (workspace:^ pins go stale on a minor bump, celilo#172; the CI version commit now regenerates it, #550),
  stale module bundles (modules run their bundled copy, celilo#173), stale apt-repo server, `.deb` version
  ordering. If a fix "shipped" but the signal is wrong, suspect a stale
  artifact in the chain before re-doing work.
- **Clean the tree without `git stash`** — move strays aside, restore
  after ([[feedback_never_git_stash]]).
- **Semver is decided at PR time, not at release time.** Every PR carries a
  changeset (CLAUDE.md's Changeset policy) and the bump level was agreed with
  the operator *then*; `changeset version` in CI only applies what was already
  written. Do NOT stop mid-release to ask "patch or minor?" — that decision
  already happened. If a package genuinely has no changeset, that's a missing
  changeset on a merged PR: say so, and fix it as its own PR.
- **The celilo server is reached ONE way: the `mcp__celilo__*` tools** (see
  `/celilo-deploy` §0). No SSH, no alias, no `celilo-target.json`, no local
  `./celilo`. MCP config is per-session, so this works from any clone or
  worktree without setup. If those tools are absent from the session that is an
  MCP-configuration problem — say so and stop; never improvise a transport.
- **A CI release sweeps everything — don't ask about it.** `release.yml` runs
  `bun run publish --yes --allow-stale` unconditionally, so every drifted
  module manifest and every stale workspace package ships on that run. A
  narrow release is not achievable on the CI path, and mid-release is the
  wrong time to raise it: if the operator needs one, that's a reason to use
  §3, not a question to interrupt with. Say what the sweep will carry, then
  proceed.
- **Never dispatch release.yml while another release is in flight, and never
  re-dispatch as a retry.** Check `list_runs` for an active run and for an open
  `changeset-release/main` PR first. The publish path is not idempotent (#383):
  a re-run burns a `+N` on every module and apt 500s on a duplicate. After a
  failed run, **read the log** and establish which steps already succeeded
  before firing again — never re-fire blind.

---

## §3 — Fallback: local publish (when CI can't run)

**Escape hatch, not the default.** Use it only when the runners are down, or
for a deliberately narrow / throwaway release CI can't express.
Preconditions: the operator has `NPM_TOKEN` and `CELILO_PUBLISH_TOKEN`
locally, the tree is clean, and they've explicitly OK'd publishing off-CI.

- `/ship-alpha` and `bun run publish --alpha` remain the iteration path for
  throwaway prereleases. Alpha mode skips both stale gates by design
  (`options.mode.kind === 'alpha'`, `apps/celilo/src/cli/commands/publish/index.ts`).
- A real local release is `bun run publish --dry-run` first — report the full
  preflight (Publishing Protocol, CLAUDE.md) — then `bun run publish`:
  - **Dirty tree** — the publish refuses untracked files too (`git status
    --porcelain` sees the WHOLE repo). Move strays aside (`mv … /tmp`,
    restore after) — **never `git stash`** ([[feedback_never_git_stash]]).
  - **Workspace stale-version** — a `packages/*` src change after its last
    version bump. Ask before bumping; off the CI path the semver call is live
    again.
  - **Module stale-manifest** — `bun run publish` offers to release-touch +
    commit inline.
  - **Bundled-dep staleness (modules run their bundled copy, celilo#173)** — `module publish` `bun install`s
    each module's `scripts/` and asserts bundled `@celilo/*` == workspace
    before pack; a mismatch fails loudly. **Never `--allow-stale` without the
    operator's explicit OK.** For one module only: `bun
    apps/celilo/src/cli/index.ts module publish modules/<m>`.
  - Capabilities publishes before cli (cli retries on npm propagation).
    `@celilo/e2e` may 413 (keep artifacts out of the e2e npm tarball, celilo#116) — cli still goes up.
- **Build the `.deb`** (cli change only): `CELILO_VERSION=<x.y.z-alpha.N>
  CELILO_EPOCH=<e> bash packaging/celilo/scripts/build-deb.sh arm64`
  (celilo-mgr is **arm64**). Version ordering matters: a concrete
  `CELILO_VERSION` is Debian-ified (`-alpha.N` → `~alpha.N`, sorts as a
  prerelease BELOW the release); `CELILO_EPOCH` lifts it above a
  previously-mis-versioned deb. To supersede `1:0.5.0~alpha.2` use
  `CELILO_VERSION=0.5.0-alpha.3 CELILO_EPOCH=1`. Confirm the installed
  version first (`apt-cache policy celilo` on celilo-mgr).
- **apt_publish it**: `POST https://apt.celilo.computer/-/publish` with
  `Authorization: Bearer <token>` (the `celilo-apt-repo` `upload_token`
  secret via `mcp__celilo__*`; don't echo it), `X-Filename:
  celilo_<x.y.z-alpha.N>_arm64.deb` matching `^celilo[a-z0-9_.+-]+\.deb$`
  (NO `:`/`~` — sanitize; reprepro reads the real version from the control
  block), `--data-binary @<path>`.
  ⚠️ If the live apt-repo server predates the `%7e` decodeURI fix a
  tilde-versioned deb 404s on fetch — redeploy celilo-apt-repo first, and
  verify with `curl -o /dev/null -w '%{http_code}' …%7e….deb`.

Then rejoin at **[4/6]**.

---

## Reference

- **The pipeline itself: `.forgejo/workflows/release.yml`** — read it when a run
  surprises you. Every comment block in it documents a specific past failure
  (runs 930/949/950/955/961/966/971, PRs #369/#370/#372/#399/#443). In
  particular: `changeset publish` is deliberately NOT used (npm doesn't
  understand bun workspaces and shipped `workspace:^` verbatim, publishing an
  uninstallable `@celilo/cli@0.12.0`). Don't "simplify" it.
- Why the push-to-main trigger is off: **not** celilo#215 any more (that was the
  bring-up-era alpha reconciliation). It is the 2026-08-16 operator decision
  recorded in `release.yml`'s `on:` block — builder load and a moving version-PR
  base. See the ⚠️ under §1.
- Design: `apps/celilo/designs/FORGEJO_CI_PUBLISH.md` — tracked and readable, but
  that directory is **gitignored** (CLAUDE.md's design-docs trap: anything NEW
  written there is silently untracked). Read it; don't add to it.
- The full chain + every pitfall: memory `project_celilo_release_rollout_chain`.
- Publishing Protocol + Phase-0 context: `CLAUDE.md`.
- `.deb` / apt internals: `openspec/specs/apt-package-install/spec.md`, `modules/celilo-apt-repo/`.
- Sub-skills: `/ship-alpha` (publish), `/celilo-deploy` (on-server redeploy).
- Delivery-chain issues: apt upgrade does not run DB migrations (celilo#169) (apt migrations), workspace:^ pins go stale on a minor bump (celilo#172) (stale lock),
  modules run their bundled copy (celilo#173) (stale module bundles), keep artifacts out of the e2e npm tarball (celilo#116) (e2e 413).
