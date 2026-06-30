# Unified Management — No SSH in Modules

**Status:** Draft for review
**Branch:** `unified-mgmt`

## Context

Celilo manages the fleet through three layers that don't agree with each other:

- **Terraform** — declarative, idempotent, provisions infra.
- **Ansible** — declarative, idempotent, configures the box.
- **Imperative SSH in module hooks** — ad-hoc `ssh root@host "..."` strings
  scattered through `modules/*/scripts/`.

The third layer is the problem. Imperative SSH is non-idempotent (the iptables
provider literally comments that its `iptables -A` adds are non-idempotent —
`modules/iptables/scripts/firewall-functions.ts:108`), has no plan/diff, leaves
the box in an unknown state on partial failure, hides what's actually on the
machine from anyone reading the Ansible, and hand-rolls escaping/secrets/timeouts
(badly) in every module.

### The load-bearing fact

**Hook scripts run in-process on the celilo orchestrator, not on the target
box** (`apps/celilo/src/hooks/executor.ts:10-17`). That is *why* SSH leaks into
hooks: the hook is already on the wrong machine, so it opens an outbound SSH to
reach the box.

And critically — **Ansible already runs first.** The deploy pipeline
(`apps/celilo/src/services/module-deploy.ts`) is: Terraform → Ansible inventory →
Ansible run → **then** hooks. So every SSH command in a hook is imperative work
happening *after* the declarative converge already finished.

This reframes the goal. It is not "Ansible vs SSH" — Ansible is already there.
The goal is: **stop work leaking out of the declarative phase into post-hoc SSH,
and give it a typed home instead.**

## The principle

> **Modules never SSH.** A module declares desired state and calls `converge`,
> calls another module's typed capability method, or calls a celilo runtime
> primitive. SSH exists only inside Ansible's transport and inside celilo's
> primitive implementations — **never in a module script.** Inter-module APIs
> are capability methods (typed, idempotent, fail-loud), not a bespoke RPC layer.

"No SSH" is the slogan; this is the actual rule. SSH does not disappear — it
retreats to two places (Ansible's transport, and the implementation of a small
fixed set of celilo primitives) and is banned from module code. The recurrence
gate (below) enforces it mechanically.

**Non-goal / the trap to avoid:** do not build a generic inter-module RPC bus,
and do not reinvent Ansible in TypeScript to satisfy the slogan. The richness is
*emergent* (modules expose good typed methods); the framework is *tiny* (a
handful of primitives + "capability methods may do runtime I/O").

## First-class split: two kinds of inter-module API

These look alike and have completely different semantics. Conflating them is how
this design goes wrong, so the split is first-class.

| | **Deploy-time capability data** (exists today) | **Runtime operations** (the new emphasis) |
|---|---|---|
| Example | `$capability:dns_external.server.ip` | `provisionOidcClient()`, `mintToken()`, `queryAppState()`, `tailLog()` |
| When | Resolved once, at generation/deploy | Called against a *live* app, possibly repeatedly |
| Failure axis | Provider must be **deployed before** consumer | Provider must be **running & healthy at call time**, every time |
| Auth | None — just data in celilo's DB | Real — module A drives module B's running API |
| Idempotency | N/A (pure data) | **Required** — provision-or-return-existing, or every redeploy spawns duplicates |
| Backing | celilo DB / variable resolver | the app's HTTP API, or a celilo primitive (`runAppCommand`) |

Two consequences to design around:

1. **Liveness becomes a dependency.** A deploy-time capability dependency means
   "deploy order." A *runtime* dependency means "B must be up whenever A asks" —
   a monitoring concern that does not exist today. A runtime op against a down
   provider must fail loud with "provider not healthy," not hang or half-succeed.
2. **Runtime writes must be idempotent**, same discipline already enforced on
   Ansible tasks. `mintToken`, `provisionOidcClient` → provision-or-return-existing
   every time.

The existing capability model **is** the bus — `RUNTIME_CAP` is the backbone
(see frequency table). The only conceptual change is: a capability method may do
*runtime I/O against a running app*, not only hand over deploy-time data.

## The primitive set

Derived from an exhaustive per-callsite review of every module under
`modules/*/scripts/`. SSH lives only inside these implementations.

**There is already a seam to build on:** `Runner`/`execRunner` in
`@celilo/capabilities`. About half the modules already use `run(cmd, {timeoutMs})`;
the rest call `node:child_process` directly. Both still hand-build raw
`ssh root@host "..."`. These primitives extend that existing seam — not greenfield.

### Backbone (load-bearing, mostly already exists)

- **`RUNTIME_CAP`** *(~38 callsites)* — a capability method doing runtime I/O
  against a running app. Already the backbone: `idp` (OIDC/token), `source_forge`,
  `dns_internal` (technitium), `dhcp_server` (greenwave), `dns_registrar`
  (namecheap), `firewall`, `public_web`. **Not a primitive — the capability system
  itself.** Get it ergonomic and most modules convert mechanically.
- **`probe(system, check)`** *(~22 callsites)* — read-only health
  (`systemctl is-active`, `curl localhost`, `dig`). Every module has 2–3. Thin
  read-only wrapper; explicitly *not* Ansible (Ansible is a one-shot converge
  engine, not a monitor).

### Config (desired-state, incl. runtime-computed content)

- **`converge(system)`** *(~16 callsites, concentrated in iptables)* — render
  desired state to an Ansible slice and apply. For "make the box match config."
- **`applyRenderedConfig(system, path, content, {reload})`** — converge of
  *runtime-computed* content. Needed because caddy's Caddyfile
  (`setup-network.ts:98`) and knot's Unbound views
  (`dns-internal-functions.ts:152`) are assembled at hook time from the
  `web_routes` DB table that *other modules* populate during the same deploy —
  the content is unknown at static-Ansible render time. This is converge +
  reloadService fused.

### Runtime ops

- **`runAppCommand(system, cmd) → output`** *(~9 callsites)* — run on the box,
  capture stdout. For runtime values (sqlite version scalars, admin CLI reads).
  SSH under the hood, but typed/escaped/timeout-bounded.
- **`runAppCommandWithSecret(...)`** — secret-aware variant: secret on stdin not
  argv, redaction in logs. Required for the OIDC/token/admin-bootstrap cluster
  (`forgejo/scripts/setup.ts:298,323,457`; runner/builder `register --token`),
  where **Forgejo has no HTTP API** so it cannot become a clean `RUNTIME_CAP`.

  **These two are the only sanctioned raw-exec path, and they should sting to
  use.** They are escape hatches for apps with no HTTP API and no Ansible-able
  desired state — rare as hen's teeth. Every `runAppCommand*` callsite **MUST**
  carry an inline justifying comment naming why no capability/HTTP/converge path
  exists:

  ```ts
  // escape-hatch: forgejo admin token mint — no HTTP API for this in forgejo
  const token = await ctx.runAppCommandWithSecret(system, ...);
  ```

  The recurrence-gate lint flags an uncommented `runAppCommand*` call as an error.
  Reach for these last, after `RUNTIME_CAP` (app HTTP API) and `converge` are both
  ruled out.

- **`restartService` / `reloadService(system, unit)`** *(~11 callsites — NEW)* —
  systemctl + `caddy reload`. Pervasive, small, currently hand-rolled as
  `ssh … systemctl …` in caddy, authentik, forgejo, runner, builder, knot.
- **`waitFor(predicate, {timeout, backoff})`** *(~5 callsites)* — generic poll:
  ACME cert file appears, app API ready. `predicate` is **not** a bash string
  (that would just be `runAppCommand` in a loop — the thing we're killing). It's
  an **async thunk the orchestrator polls** with backoff/timeout/heartbeat, and
  it's a *combinator over the other primitives* —
  `waitFor(() => probe(system, certCheck))` or
  `waitFor(() => grepLog(system, 'caddy', {pattern: 'certificate obtained'}))`.
  `waitFor` itself never touches the remote; it repeatedly calls
  `probe`/`grepLog` until the predicate is truthy. Absorbs the caddy ACME poll +
  its idle-timeout heartbeat hackery.

### Observability

- **`tailLog` / `grepLog(system, unit, {pattern, lines})`** *(~2 callsites
  today)* — read/grep journald or log files. Only the caddy `diagnoseAcme`
  journalctl uses it now, but it's a first-class primitive because it's the read
  side of the "modules expose rich, queryable runtime state to each other"
  direction — a forward-looking surface, not just today's callsite count. Kills
  the ad-hoc `ssh … journalctl … | grep` string-building.

### Data movement (the must-add — none of the proposed five covered it)

- **`fetchFile` / `pushFile` / `streamBackup` / `streamRestore`**
  *(~18 callsites — NEW, the single biggest gap)* — binary streaming in/out:
  `tar -cf - | ssh`, `cat dump | ssh psql`, `cat snapshot.db > local`.
  `runAppCommand → string` physically cannot do this (string return, no binary
  stdin). Concentrated entirely in the 4 backup/restore files (authentik ×7,
  forgejo ×9, +2 fetches). **This is the load-bearing must-add.**

## Frequency signal

| Target | count | verdict |
|---|---:|---|
| `RUNTIME_CAP` | ~38 | backbone; already exists |
| `probe` | ~22 | backbone; thin wrapper |
| `converge` (+ runtime-computed config) | ~16 | mostly iptables |
| `LOCAL` (orchestrator-only, not remote) | ~14 | stays as-is |
| `restartService`/`reloadService` | ~11 | **NEW**, pervasive |
| `runAppCommand` (+ secret-aware) | ~9 | NEW variant for secrets |
| `streamBackup`/`streamRestore`/`fetchFile`/`pushFile` | ~18 | **NEW, must-add** |
| `waitFor` | ~5 | small |
| `tailLog`/`grepLog` | 2 | official primitive; read side of queryable state |

**Bottom line:** `RUNTIME_CAP` + `probe` cover ~60% and already exist — most
modules convert mechanically. The two genuine build items are **backup/restore
streaming** and **restart/reload**. The OIDC/token cluster is the
security-sensitive corner (`runAppCommandWithSecret`).

## Hard cases (call them out explicitly)

- **iptables is not special — it's the caddy pattern.** It looks imperative today
  (per-rule `iptables -A` over SSH + hand-rolled `iptables-save`), but it's the
  exact same shape as caddy's Caddyfile: a desired ruleset assembled at runtime
  from a celilo DB table (the **port-forward registry**) that consumer modules
  write to via `exposeService`. So:
  - `exposeService` writes **desired state** to the registry (DB), then triggers
    a **converge**.
  - Converge renders the *full* ruleset → Ansible's `iptables`/`nftables` module →
    applies. That module is idempotent **and** owns reboot-persistence (via
    `netfilter-persistent` / `community.general`), so **hand-rolled
    `iptables-save` disappears entirely** — there is no need for it.
  - The one runtime value (external interface) is an Ansible **fact**
    (`ansible_default_ipv4.interface`), not an SSH probe.

  This is the same reconcile pattern already documented in
  `v2/PUBLIC_WEB_PROVIDER_RECONCILE.md`. No per-rule SSH, no manual save.

- **Backup/restore** is genuinely imperative point-in-time data movement, not
  desired-state. It gets its own streaming lane; do not contort it into converge.
- **Health checks** are monitoring, not config. Read-only `probe`, never Ansible.

## What stays as-is (do not touch)

- **`LOCAL`** (~14) — celilo-mgmt discovery/backup/restore, `apply-config`,
  `secret set`. Runs on the orchestrator against celilo's own DB/CLI. Not remote.
- **Deploy-time capability data** — the existing `$capability:` resolver.
- **HTTP-API providers** (namecheap, greenwave, technitium, the Forgejo/Authentik
  REST surfaces) — already `RUNTIME_CAP`, no SSH. The model to copy.

## Migration approach

Incremental, module-by-module, lazy:

1. Land the primitives on the `Runner`/`execRunner` seam in `@celilo/capabilities`.
   Start with `probe`, `restartService`/`reloadService`, and the streaming set
   (highest callsite count, mechanical conversion).
2. Stomp SSH out one module at a time, starting where the win is biggest
   (iptables idempotency bug; backup/restore streaming).
3. Iterate the primitive set as we go — it's a "good start," not frozen. A
   wrong/missing primitive surfaces the moment a module won't convert cleanly.

## Enforcement (recurrence gate)

Two layers, both cheap, that make raw remote exec mechanically impossible in
module scripts — not just discouraged:

1. **Biome `noRestrictedImports`** over `modules/**/scripts/` banning
   `node:child_process`, `ssh2`, and `net`. AST-aware, so it catches the import
   in-editor and in CI — stronger than a grep for `ssh`.
2. **Publish-time static scan in the `.netapp` packer** — the registry **rejects**
   a module whose bundled scripts reference those imports (or build raw
   `ssh root@` strings). This is the un-bypassable gate: a dev who skips local
   lint cannot sneak a child_process import past the registry boundary.

The same scan enforces the `runAppCommand*` rule: an uncommented escape-hatch
call (no `// escape-hatch:` justification) is a lint error. A runtime sandbox
(vm/worker with a constrained loader) was considered and **skipped** — overkill
for Phase 0, and Bun's sandboxing is weak. Lint + publish-gate is enough.

## Deliverable: shipped module-developer's primitives guide

A primitive nobody can discover is dead weight. This work must produce a
**comprehensive primitives guide that ships inside `@celilo/cli`** and is the
source of truth for module authors (human and agent).

**Where it lives (so it actually ships):** the shipped docs
(`AGENTS.md`, `CELILO_SUBSYSTEMS.md`, `CELILO_CORE_MODULES.md`) are bundled via
`apps/celilo/package.json#files[]` and referenced from `AGENTS.md` as `./X.md`.
The big `design/MODULE_DEVELOPMENT_GUIDE.md` (~3100 lines) is *not* bundled — its
`../../design/` path doesn't resolve inside the installed npm package. So the new
guide must:

1. Live at **`apps/celilo/MODULE_PRIMITIVES.md`** (single canonical copy — do not
   duplicate; same discipline as `CELILO_SUBSYSTEMS.md`).
2. Be added to **`apps/celilo/package.json#files[]`**.
3. Be referenced from **`apps/celilo/AGENTS.md`** in the docs list (as
   `./MODULE_PRIMITIVES.md`), and the mental-model **Hook** bullet updated to say
   hooks reach remote systems *only* through these primitives — never SSH.
4. Get the **must-fix corrections** to `design/MODULE_DEVELOPMENT_GUIDE.md` (below).

**MODULE_PRIMITIVES.md vs MODULE_DEVELOPMENT_GUIDE.md — division of labour.**
A TOC audit settled this: the dev guide is ~3100 lines, of which **~82% is
authoring content with nothing to do with primitives** — manifest reference,
the `$self/$capability/$secret` variable system, capability declaration,
zero-config/IPAM/inventory, secrets schema, the build system, testing tiers,
common patterns. `MODULE_PRIMITIVES.md` must **not** duplicate any of that;
it cross-links to the guide for authoring and owns only the remote-ops surface
(the rule, the split, the primitives, the decision table, the anti-patterns).
Keep PRIMITIVES focused and shipped; do **not** promote the whole guide into
`files[]` — it's `🚧 DRAFT`, full of repo-relative paths that break in the
installed package, and documents an aspirational Nix build no module uses.
Shipping it wholesale ships rot.

**But the guide actively teaches the anti-pattern, so it must be corrected as
part of this work** (the audit found exactly these):

- **Quick Start health-check example** (guide ~L161-211) imports `execSync` and
  SSHes `systemctl is-active` from a hook — the single most-copied example in the
  guide, teaching precisely what we're banning. **Rewrite to use `probe`.**
- **"Where hooks run" paragraph** (guide ~L1056-1059) blesses "do it on the
  target **typically via SSH**; the `run` runner wraps this." **Replace** with the
  deploy-time-data-vs-runtime-ops split + a pointer to `MODULE_PRIMITIVES.md`.
- Add a one-line "modules never SSH — use the primitives" callout to the **Hooks**
  (~L1043) and **Health Checks** (~L2402) sections.
- **Fix the `AGENTS.md` "start here" link**: point the runtime-ops half at the
  in-package `./MODULE_PRIMITIVES.md`; keep the `../../design/...` guide link as a
  clearly-labelled "full authoring reference (repo only, not in the npm package)."

**Scope caveat for the rule (so the guide rewrite doesn't overcorrect):**
"never SSH" means **no raw shell/SSH from hooks** — it does **not** ban runtime
calls. Capability functions doing HTTP `fetch()` against an app's API (the
`RUNTIME_CAP` backbone the guide correctly teaches) are exactly right and stay.
The rule is: reach a remote box only through a primitive or a capability method,
never a hand-built `ssh`/`child_process` call.

**What it must cover:**

- **The rule** — modules never SSH; the full principle statement.
- **The two-kinds split** — deploy-time capability data vs runtime ops, with the
  liveness + idempotency consequences.
- **Every primitive** — signature, when-to-use, the idempotency contract,
  secret-handling (for `runAppCommandWithSecret`), failure semantics
  (fail-loud-on-unhealthy-provider).
- **A decision table** — "I want to do X → use primitive Y" (the stable,
  already-determined part: ship a config file → `applyRenderedConfig`; restart a
  service → `restartService`; mint a token → `runAppCommandWithSecret`; check
  health → `probe`; stream a backup → `streamBackup`; read logs → `tailLog`…).
- **An anti-pattern section** — the raw-`ssh`/`child_process` patterns being
  retired, each with its primitive replacement (doubles as the lint rationale).

**Cadence (part of "done"):** the guide is written *incrementally as each
primitive lands* — **a primitive isn't done until the guide documents it**,
mirroring the existing "keep the inventories current" discipline for
`CELILO_SUBSYSTEMS.md`. No big-bang guide for unbuilt APIs; no merged primitive
without its guide entry. The CI recurrence-gate lint and the guide's anti-pattern
section share one source of truth.

## Housekeeping

`HookContext` is declared twice and the copies are drifting — the hook-name
lists in `packages/capabilities/src/types.ts:68` and
`apps/celilo/src/hooks/types.ts:52` are out of sync. Any new `ctx.*` primitive
lands in that seam; de-duplicate as part of this work or it bites.

## Resolved decisions

1. **Streaming primitive shape** → **separate, named** primitives
   (`streamBackup`/`streamRestore`/`fetchFile`/`pushFile`). Backup/restore is a
   distinct lane; clearer named than overloading `runAppCommand` with
   `{stdin, stdout, binary}`.
2. **Manifest schema-level split** → **no split.** Runtime ops stay "a capability
   that happens to do live I/O"; the deploy-time-vs-runtime distinction is
   first-class in *prose* (and in the liveness/idempotency contracts), not in the
   manifest schema. *Deferred unless the liveness dependency graph later needs to
   be auto-generated from declarations.*
3. **iptables firewall reconcile** → **full desired-ruleset reconcile via
   Ansible** (see Hard cases). Desired ruleset lives in the port-forward registry;
   `exposeService` writes state + triggers converge; Ansible's `iptables`/
   `nftables` module applies and persists. No per-rule SSH, no manual
   `iptables-save`.
4. **Health-check ownership** → **on-demand `probe` only, this effort.**
   `health_check` stays a hook using the `probe` primitive; runtime caps `probe`
   their provider before acting and fail loud if unhealthy. A continuous
   **health-probe subsystem** (declarative per-module probes + the existing event
   scheduler + health state in the DB + failure events + `celilo health`) is a
   real future want — it would turn the runtime-liveness check into a cheap
   lookup — but it's a big build orthogonal to killing SSH. **Spun out to its own
   future design doc**, seeded by the liveness need; the declarative-probe
   registry is the eventual bridge.
