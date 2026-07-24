---
name: celilo-release
description: Ship a committed celilo change all the way to the live fleet — the full publish → .deb → apt → redeploy → verify chain, with the delivery-chain freshness gates baked in. Use when the user wants a fix to actually reach prod/celilo-mgr ("roll this to the fleet", "ship X to prod", "release and deploy", "do the prod rollout", "/celilo-release"). Composes /ship-alpha (publish) and /celilo-deploy (on-server redeploy); owns the .deb+apt middle and the "what changed → what must ship" decision that the sub-skills don't.
user-invocable: true
allowed-tools:
  - Bash
  - Read
  - AskUserQuestion
---

# /celilo-release — ship a change to the live fleet, end to end

Takes a **committed** change and drives it all the way to running on
celilo-mgr, narrated like an operator wants to watch it (clean numbered
stages, time estimates, real-signal verification). It is the conductor;
the heavy lifting is delegated:

- **Publish** (npm + registry): `/ship-alpha` / `bun run publish`.
- **On-server redeploy**: `/celilo-deploy` (the `module update` / `module
  deploy` flow on celilo-mgr).

This skill owns the parts neither does: the **`.deb` + apt** middle, the
**delivery-chain freshness gates**, the **`.deb` version ordering**, and —
most important — **deciding the MINIMAL correct delivery path for what
actually changed.** Getting that decision wrong is the #1 time-waster (we
once republished + redeployed caddy and the fix still didn't land because
the change lived in a *bundled* dep, ISS-0104).

---

## §0 — The decision: what changed → what must ship (read FIRST)

celilo code lives in layers, and each layer reaches the fleet by a
different path. Identify which layer your change touched, then ship
exactly that path — no more, no less.

| Change is in… | Reaches the fleet via… | Path |
|---|---|---|
| **A module's OWN script** (`modules/<m>/scripts/*.ts`, e.g. caddy `setup-network.ts`, technitium `on-system-event.ts`) | republish that module → `module update` (sweep) → `module deploy <m>` | publish-module → redeploy. **No cli / .deb.** The hook runs from celilo-mgr's refreshed module def. |
| **`@celilo/capabilities`** (capability *implementation* — `createPublicWeb`, `generateStaticBlock`, `upload_static_assets`, firewall/idp logic) | bump+publish capabilities → **republish EVERY module that bundles it** → redeploy those modules | publish-cap → **republish-consumers** → redeploy. ⚠️ A module runs the capability code it BUNDLES (`scripts/node_modules/@celilo/capabilities`), not the main install — so republishing the module is mandatory, and the bundle must be refreshed first (ISS-0104, now gated in `module publish`). |
| **`@celilo/cli`** (`apps/celilo/src/**` — deploy pipeline, capability-loader, the dispatcher/bridge wiring) | bump+publish cli → build `.deb` → apt_publish → apt upgrade on celilo-mgr | publish-cli → **.deb → apt → apt upgrade**. Modules only if they also changed. |
| **A DB migration** (`apps/celilo/src/db/drizzle/*`) | ships with the cli, but the apt postinst does NOT auto-apply it (ISS-0100) | after apt upgrade, **verify/apply migrations** on celilo-mgr before deploys. |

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

Not every release needs every stage — §0 tells you which. A
module-script fix is stages 1·(publish-module), 5, 6. A capability fix
adds 1·(republish-consumers). A cli fix adds 2–4.

**[1/6] Publish (~2–4 min).** `bun run publish --dry-run` first; report the
full preflight (per the Publishing Protocol in CLAUDE.md). Resolve:
- **Dirty tree** — the publish refuses untracked files too (`git status
  --porcelain` sees the WHOLE repo). Move strays aside (`mv … /tmp`,
  restore after) — **never `git stash`** ([[feedback_never_git_stash]]).
- **Workspace stale-version** — a `packages/*` src change after its last
  version bump. **Ask before bumping** (semver is the operator's call).
- **Module stale-manifest** — `bun run publish` offers to release-touch +
  commit inline.
- **Bundled-dep staleness (ISS-0104)** — `module publish` now `bun
  install`s each module's `scripts/` and asserts bundled `@celilo/*` ==
  workspace before pack; a mismatch fails loudly (`--allow-stale` to
  override). If you only need ONE module, `bun apps/celilo/src/cli/index.ts
  module publish modules/<m>` (the local CLI carries the gate).

  Then publish. Capabilities publishes before cli (cli retries on npm
  propagation). `@celilo/e2e` may 413 (ISS-0047) — cli still goes up.

**[2/6] Build the `.deb` (~30s) — ONLY for a cli change.**
`CELILO_VERSION=<x.y.z-alpha.N> CELILO_EPOCH=<e> bash
packaging/celilo/scripts/build-deb.sh arm64` (celilo-mgr is **arm64**).
Version ordering matters: a concrete `CELILO_VERSION` is Debian-ified
(`-alpha.N` → `~alpha.N`, sorts as a prerelease BELOW the release);
`CELILO_EPOCH` lifts it above a previously-mis-versioned deb. To supersede
`1:0.5.0~alpha.2` use `CELILO_VERSION=0.5.0-alpha.3 CELILO_EPOCH=1` →
`1:0.5.0~alpha.3`. Confirm the current installed version first
(`apt-cache policy celilo` on celilo-mgr) so you pick a version that sorts
above it.

**[3/6] apt_publish the `.deb` (~10s) — ONLY for a cli change.**
`POST https://apt.celilo.computer/-/publish` (publicly reachable):
- `Authorization: Bearer <token>` — token is the `celilo-apt-repo`
  `upload_token` secret (`sudo -u celilo celilo module secret get
  celilo-apt-repo upload_token` on celilo-mgr; don't echo it).
- `X-Filename: celilo_<x.y.z-alpha.N>_arm64.deb` — must match
  `^celilo[a-z0-9_.+-]+\.deb$` (NO `:`/`~` — sanitize; reprepro reads the
  real version from the `.deb` control).
- `--data-binary @<path-to-.deb>`.
- ⚠️ If the live apt-repo server predates the `%7e` decodeURI fix, a
  tilde-versioned deb 404s on fetch — **redeploy celilo-apt-repo first**
  (`module update` + `module deploy celilo-apt-repo`). Verify with
  `curl -o /dev/null -w '%{http_code}' …/pool/.../celilo_…%7e….deb`.

**[4/6] apt upgrade on celilo-mgr (~1–2 min) — ONLY for a cli change.**
`sudo apt-get update … && sudo apt-get install -y --only-upgrade celilo`.
Confirm `celilo --version`. **If the change carried a migration**, verify
it applied (ISS-0100) — the postinst won't; check the schema / run the
migrate step before any deploy.

**[5/6] Refresh defs + redeploy (~3–5 min/module).** On celilo-mgr:
`sudo -u celilo celilo module update` (registry sweep — refreshes ALL defs,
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
- **Freshness gates are load-bearing** — stale `bun.lock` (ISS-0103),
  stale module bundles (ISS-0104), stale apt-repo server, `.deb` version
  ordering. If a fix "shipped" but the signal is wrong, suspect a stale
  artifact in the chain before re-doing work.
- **Clean the tree without `git stash`** — move strays aside, restore
  after ([[feedback_never_git_stash]]).
- **Ask before a workspace version bump** (semver is the operator's call).
  Module manifests auto-revision; alpha during iteration
  ([[feedback_alpha_publishes]]).
- **The celilo server is reached via the SSH alias in
  `.claude/celilo-target.json`** (written by `celilo-setup.ts`; the real IP
  lives only in `~/.ssh/config`, so nothing names or routes to the box here).
  If `target.vpn.required` and SSH times out, the VPN is down — say so
  plainly, don't improvise another box (per `/celilo-deploy` §0–§0.2). Every
  celilo command + log read is `sudo -u celilo` there. Missing file → the
  operator hasn't run `bun .claude/skills/celilo-setup.ts --ip <ip>` yet.
- **Don't bundle unrelated drift.** If the publish surfaces a pre-existing
  stale workspace package (e.g. an unshipped capabilities fix), surface it
  and let the operator decide scope — shipping it may widen the rollout
  (cli → .deb → apt) beyond what was asked.

---

## Reference

- The full chain + every pitfall: memory `project_celilo_release_rollout_chain`.
- Publishing Protocol + Phase-0 context: `CLAUDE.md`.
- `.deb` / apt internals: `openspec/specs/apt-package-install/spec.md`, `modules/celilo-apt-repo/`.
- Sub-skills: `/ship-alpha` (publish), `/celilo-deploy` (on-server redeploy).
- Delivery-chain issues: ISS-0100 (apt migrations), ISS-0103 (stale lock),
  ISS-0104 (stale module bundles), ISS-0047 (e2e 413).
