# Managed browser runtime — design

## Context

### What exists today

celilo has exactly one runtime browser consumer in the fleet, and it is not a
celilo module: `lunacycle`, an operator-owned module repo. Its `health_check`
hook and its `deploy.completed.lunacycle` bus subscriber each independently
launch Chromium on celilo-mgr.

celilo core's only other Playwright reference is `modules/forgejo/e2e/package.json`
— test-only, with a `postinstall` that runs `bunx playwright install chromium`
on the developer's machine. `modules/archive/namecheap-api/scripts/namecheap-browser.ts`
was a second runtime consumer before it was archived; it depended on the full
`playwright` package (which does ship browsers) rather than `playwright-core`,
used `HookContext.debug` for a visible browser, persisted cookies to disk, and
wrote screenshots to `HookContext.screenshotDir`. Two consumers, two different
browser-provisioning strategies, neither declared.

Everything else that checks a web surface — `caddy`, `celilo-website`,
`celilo-registry`, `forgejo`, `authentik`, `tango-nexus` — checks it with
`probe(system, { kind: 'http', … })` or `fetch`. HTTP only. None of them can tell
you whether the page actually rendered.

### What celilo already owns

Most of what "a platform service" implies is already built. Verified in code:

- **Scheduling.** `monitors` (`apps/celilo/src/db/schema.ts:1109`) with
  `MonitorKind = 'module_hook' | 'builtin_check'`. 24 monitors live today,
  21 of them `module_hook`.
- **Concurrency and timeouts.** `HEALTH_CHECK_CONCURRENCY = 4`
  (`apps/celilo/src/services/health-runner.ts:233`), per-run timeouts in the hook
  executor.
- **Result semantics.** `HealthCheckItem { name, status, message, details? }`
  (`packages/capabilities/src/contracts.ts:52`), and INSTALLED ↔ VERIFIED
  transitions driven from it.
- **Alerting.** Alert keys (`module:<id>/check:<name>`), oncall policy,
  escalation policy, and an ancestor-resolving suppression tree
  (`apps/celilo/src/services/alerting/`).
- **Management-host tooling.** `PREREQUISITES` in `apps/celilo/src/system/prereqs.ts`
  declares bun, ansible, ansible-galaxy, terraform, ssh, git, curl, unzip, each
  with per-package-manager install hints, checked by `celilo system doctor`. The
  `celilo-mgmt` Ansible role installs them.
- **Browser affordances, already in the hook contract.** `HookContext.debug`
  ("Run in debug mode (e.g., Playwright headless: false)") and
  `HookContext.screenshotDir`, both at `packages/capabilities/src/types.ts:81-84`.
  The executor creates `<modulePath>/screenshots`, scans it after the run, and
  reports the newest `.png` as `HookResult.screenshotPath`
  (`apps/celilo/src/hooks/executor.ts:474,545`).

So the missing pieces are narrow: **a browser binary that something installs**,
**a way to name it that survives a client bump**, and **artifacts that survive
the run**.

### The defect, precisely

`playwright-core` deliberately ships no browsers and resolves `chromium.launch()`
through a revision-keyed cache directory. The revision is a property of the client
version, read out of each package's own `browsers.json`:

```
playwright-core 1.55.1  →  chromium revision 1193  →  ~/.cache/ms-playwright/chromium-1193
playwright-core 1.60.0  →  chromium revision 1223  →  ~/.cache/ms-playwright/chromium-1223
```

`lunacycle` passes no `executablePath` at either launch site. Its
`celilo/scripts/package.json` has no `postinstall`. Its manifest declares no
browser. `celilo system doctor` does not know browsers exist. The Chromium that
makes today's check pass arrived on celilo-mgr by a route nothing records.

Three consequences, in increasing order of how much they should bother us:

1. **Unreproducible.** Rebuild the management host from the `celilo-mgmt` module
   — the documented path — and the check breaks, for a reason nothing in the
   repo explains.
2. **Unverifiable.** There is no command that answers "will the next browser
   check be able to start?" We could not answer it while writing this document:
   the celilo MCP surface accepts validated celilo argv only, so `ls
   ~/.cache/ms-playwright` is not available to an agent, and `system doctor`
   does not cover it. That single unknown currently gates lunacycle PR #54.
3. **Unsafe to bump, unattended.** `celilo-mgmt.registry-poll` runs `celilo
   module upgrade --poll` on `timer.tick.15m`; `lunacycle` has
   `upgrade_policy: always-safe`. A published client bump reaches celilo-mgr
   within ~15 minutes with no human in the loop. `auto_upgrade` is currently
   off for `lunacycle` to hold exactly this, and that is one command to reverse.

And the failure mode is worse than a failed check. In `runSpaSmoke`
(`celilo/scripts/health-check.ts`) the module load is guarded and the smoke run
is guarded, but the `chromium.launch()` between them is bare (lunacycle#56). A
missing revision therefore throws out of the hook entirely: no named check is
recorded, `smoke_api` and `smoke_ws` never run, and celilo's own contract takes
over — `health-runner.ts:194` returns `checks: []` on hook failure, so the
operator gets a module-level alert carrying a raw
`browserType.launch: Executable doesn't exist at …` string and nothing
attributable. The same hook gates both the 15-minute monitor and deploy
verification, so it takes out both.

## User's vision

Verbatim, from the operator:

> "playwright is a service that celilo should provide. we should be able to test
> our apps from the production celilo-mgr machine using playwright. but does it
> make sense for each module to install and manage its own playwright? or should
> this be a platform service that celilo maintains on its own?"

Two parts of that premise are worth testing before designing to it.

**"each module installs and manages its own playwright"** — no module does. One
module *depends on* its own Playwright client and installs nothing at all. The
per-module cost being paid today is not duplicated installs; it is an
**undeclared binary dependency** plus ~10 MB of client JavaScript bundled into
every `.netapp` and shipped to machines that will never launch a browser
(`apps/celilo/src/module/packaging/package-rules.ts` — `scripts/node_modules` is
bundled wholesale). The second cost is real but small. The first is the bug.

**"a platform service"** — nothing here needs to be a service. There is no
long-lived process to run, no port to listen on, no state to hold. A browser is a
binary that gets exec'd for five seconds every fifteen minutes. Framing it as a
service invites a daemon, a pool, and an API, none of which the defect requires.

What *does* survive contact with the code is the strongest form of the operator's
instinct: **celilo should own the browser the way it owns terraform.** celilo
already installs terraform on the management host, pins nothing about which
modules use it, and asserts its presence in `system doctor`. A browser is the
same kind of thing and is conspicuously absent from that list.

## Goals / Non-Goals

**Goals**

- One browser on the management host, installed by celilo, pinned by celilo,
  verifiable by celilo.
- A way for a consumer to name that browser that does not move when the
  consumer's client version moves.
- The failure "the browser is not usable" surfaces as a named, attributable check
  before it surfaces as an escaped exception.
- Failure artifacts (screenshot, DOM, observed requests) survive the run and
  reach the operator.
- `lunacycle` keeps working at every point, including before it adopts anything.

**Non-Goals**

- A browser-probe API, capability, or DSL. (D5)
- A fourth `builtin_check`. (D6)
- A browser pool, daemon, or concurrency semaphore. (D8)
- Running probes anywhere other than celilo-mgr. (D8)
- Multi-browser support. Chromium only; firefox/webkit when something asks.
- Anything in `~/hobby/lunacycle`. Adoption there is a separate PR on that repo,
  sequenced after this lands, and coordinated with lunacycle PRs #54 and #55.

## Decisions

### D1: celilo installs one Chromium, into a shared tree, behind a stable symlink

`celilo-mgmt`'s Debian task list gains an install step alongside terraform and
ansible: Playwright's own installer, run once at a pinned version, into a
root-owned shared tree rather than any user's home directory.

```
/var/lib/celilo/browsers/               PLAYWRIGHT_BROWSERS_PATH for the install
/var/lib/celilo/browsers/chromium-1223/…
/var/lib/celilo/browsers/current/chrome  → symlink to the pinned build's binary
```

Three things are load-bearing here.

**A shared tree, not `~/.cache`.** Hooks run as the `celilo` service user. A
browser in some human operator's cache is reachable only by accident of who last
ran what — which is the most likely explanation for how the current binary got
there. `/var/lib/celilo` is where celilo's own state already lives.

**A stable symlink, not a version-keyed path.** `/var/lib/celilo/browsers/current/chrome`
is the contract. Consumers never learn a revision number; celilo never has to
publish one; bumping the pin is a symlink flip that needs no consumer republish.

**Full Chromium, not `chromium-headless-shell`.** `lunacycle`'s repo-root
`postinstall` fetches the headless shell while its hook calls plain
`chromium.launch()` — a mismatch worth removing rather than reproducing. The
shell is a stripped build; the marginal disk on a host with a 50 GB
`requires.system.disk` does not justify a second axis of "which binary did you
mean". Under D2 the distinction stops mattering anyway: an explicit
`executablePath` bypasses channel resolution entirely.

The role also installs the OS library dependencies (`playwright install-deps`,
which needs root and apt — both available in an Ansible task) and
`fonts-liberation`. The fonts are not cosmetic: celilo-mgr today has no fonts
installed at all, so headless Chromium draws zero glyphs, every text node gets a
zero-size box, and Playwright reports a perfectly present element as `hidden`.
`lunacycle`'s smoke check works around this with `state: 'attached'` and a long
comment explaining why. One apt package turns visibility back into an assertion
consumers may make.

*Alternatives considered.* **Distro Chromium via apt** — on Ubuntu 24.04 arm64
(what celilo-mgr runs) `chromium` is a snap-only transitional package;
confinement and a service-account launch make that a poor fit for unattended
execution. **A container** — celilo-mgr has docker, but a container adds an image
to pull, a runtime to keep healthy, and a networking hop, to run a process that
already runs fine. **Install on first use** — a lazy download that fails
unattended, during a health check, is the failure this change exists to prevent.

### D2: The seam is `resolveBrowserExecutable()` in `@celilo/capabilities`, not a hook-context field

```ts
// packages/capabilities/src/browser.ts
export function resolveBrowserExecutable(): string;  // throws BrowserUnavailableError
export class BrowserUnavailableError extends Error {}
```

Consumers call it and pass the result through:

```ts
const browser = await chromium.launch({ executablePath: resolveBrowserExecutable() });
```

**Why a function and not `HookContext.browserExecutablePath`.** `lunacycle` has
two launch sites and only one of them is a hook. `celilo/scripts/smoke-handler.ts`
is an event-bus subscriber subprocess; the bus dispatcher injects neither config
nor secrets nor a `HookContext` (the handler shells out to `celilo module config
get` for exactly that reason). A field on `HookContext` would serve one of the
two call sites in the one module that needs it. A function both sites can import
serves both, needs no injection, and is trivially testable.

Modules already bundle `@celilo/capabilities` — it is the one thing they are
allowed to import — so this adds no new dependency. It does mean a module runs
the copy it *bundles* (celilo#173), so a consumer adopts the helper by bumping
its bundled capabilities, which `lunacycle` is doing anyway.

**Why `executablePath` and not a shared `PLAYWRIGHT_BROWSERS_PATH`.** Setting
that environment variable in the hook environment is a smaller diff and it is
wrong. The tree contains one revision. A consumer pinned to a client whose
revision is not that one would resolve into an empty directory and fail — which
is precisely today's bug, relocated. `executablePath` bypasses revision-keyed
resolution outright, which is the only version of this that actually closes it.

**Why not central pinning of `playwright-core` instead.** Requiring every module
to match a celilo-declared client version is the other way to close the skew, and
it is worse: celilo cannot enforce what a module bundles, and every client bump
would force every consumer to republish. `executablePath` inverts that — the
client is the consumer's business, the binary is celilo's. D9 covers the residual
risk (a client far from the binary's build).

**Why not a launcher helper that returns a `Browser`.** `@celilo/capabilities`
would have to depend on Playwright, which would ship it into every `.netapp` for
every module — the cost this change is trying to reduce. `@celilo/e2e` already
made this call deliberately ("bring your own playwright", `packages/e2e/README.md:292`)
and it was right. celilo hands out a path, not a browser.

### D3: A browser that is present but unlaunchable must surface as a named check

`resolveBrowserExecutable()` throwing is only half the contract. The consumer
must catch it and record a named failing item rather than letting it escape,
because celilo's own contract (`module-health-checks`: "a run that could not
execute reports nothing about the checks") deliberately reports nothing
per-check when a hook dies — correct behaviour that turns an escaped browser
error into an unattributable module-level alert.

So the requirement is on the consumer side and belongs in the spec: a browser
check SHALL bring the launch inside the same guard as the assertions, and report
`fail` with the resolver's message. lunacycle#56 is this exact bug, already
filed, and lunacycle PR #55's test harness makes the regression test about two
lines.

The `BrowserUnavailableError` type exists to make that guard easy to write
correctly — a consumer can distinguish "no browser on this host" (an
infrastructure fault) from "the page did not render" (the thing the check is
actually for) without string-matching.

### D4: `system doctor` learns about the browser

`PREREQUISITES` (`apps/celilo/src/system/prereqs.ts:80`) is a list of management-host
binaries with per-package-manager install hints, surfaced by `celilo system
doctor`. The browser joins it.

It needs one small extension: every current entry is checked with `command -v
<name>` plus a version flag, and the browser is checked by testing that
`/var/lib/celilo/browsers/current/chrome` exists, is executable, and reports a
version. That is a second check *kind* in the same table, not a new subsystem.

This turns consequence 2 above into a command. It is also the cheapest possible
mitigation for the whole class: an operator, or an agent, can answer "will the
next browser check start?" before finding out at 3am.

*Not an audit category.* `DriftCategory` drives `builtin_check` monitors and
alerting keys; adding one means a scheduled monitor and a page. "The management
host is missing a tool" is a doctor finding, the same as a missing terraform,
and `system doctor` is where an operator already looks for it. If browser checks
proliferate to the point that silent absence is a fleet risk, promoting it to an
audit category is a small follow-on — the trigger is a second browser consumer.

### D5: No browser-probe capability

The strongest argument for building one is that a contract is cheap to settle now
and expensive once three modules each own their own. That argument is real and it
still loses, for three reasons.

**One consumer, and the yardstick is not a toy.** `runSpaSmokeCheck`
(`~/hobby/lunacycle/scripts/smoke/spa-smoke.ts`) creates a context with
configurable `ignoreHTTPSErrors`; injects an OIDC access token into
`localStorage` under an application-specific key via `addInitScript` *before any
page script runs*; registers a request observer filtered on `/api/`; sets up a
`waitForResponse` matching a **named tRPC procedure** before navigating so a fast
response is not missed; navigates with `waitUntil: 'domcontentloaded'`; asserts
the response is 200 **and** decodes the body to reject a tRPC error envelope
(the server 200s those, so status alone proves nothing); then waits for a DOM
text marker with `state: 'attached'`. Any API narrower than that does not serve
the one consumer that exists. An API wide enough to serve it is Playwright's
`Page` with extra steps.

**The hard part of the API is a boundary that does not exist today.** Question 2
of the brief — how does a credential cross the capability boundary without a
module handing secrets to a shared service — dissolves the moment you stop
introducing the boundary. The module already holds its own secrets
(`HookContext.secrets`), already performs its own OIDC authorization-code + PKCE
login as `smoketest_bot`, and already injects the resulting JWT itself. A shared
probe service would require that token to be handed to something else, or would
require the service to learn how to log in as each consumer. Both are strictly
worse than what exists.

**The reusable part is already reused.** The genuinely general pieces —
scheduling, timeouts, concurrency, pass/warn/fail semantics, alert keys,
suppression, verification state — are celilo's already and every browser
consumer gets them for free by being a normal `health_check` hook. What is left
over is application-specific by construction.

**Trigger to revisit:** a second module whose browser assertions substantially
overlap the first's. At that point the shape of the shared part will be visible
rather than guessed, and it will most likely be a small library published beside
`@celilo/e2e` — not a capability, since a capability implies a *provider module*
and there is no module here to provide it. (`cross_module_read` is the one
registry entry with no provider, and it is a framework-granted *privilege*, not a
service; borrowing that slot for a browser API would be a category error.)

### D6: No fourth `builtin_check` either

A `builtin_check` monitor is bound one-to-one to an audit `DriftCategory` and
carries no module and no manifest — "a `builtin_check` has no module and no
manifest, so its row is the config"
(`apps/celilo/src/services/alerting/sweep-runner.ts:140`). Its subjects are
derived by the audit itself (machines, modules, hostnames), not configured.

A synthetic browser probe is the opposite of that in every respect: it needs a
URL, an expected marker, a named procedure, and credentials — per module. There
is nowhere in a `builtin_check` row to put any of it. The existing three
(`machines_reachable`, `disk_space`, `backups`) are all config-free fleet
sweeps, and that is not an accident.

A browser probe is a `module_hook` monitor, which is what it already is. Nothing
about the monitor system needs to change. What changes is the *environment* the
hook runs in.

### D7: Artifacts go to `screenshotDir`, and celilo stops dropping them

`HookContext.screenshotDir` already exists, the executor already creates
`<modulePath>/screenshots` and already reports the newest `.png` as
`HookResult.screenshotPath`. Two things are wrong with the path from there to an
operator.

**The health path drops it.** `health-runner.ts:175` calls `invokeHook`, then uses
`hookResult.outputs` and `hookResult.error` and never reads `screenshotPath`. So
the one code path that runs unattended, every fifteen minutes, discards the
artifact. `celilo module run-hook` and deploy errors do surface it
(`hook-run.ts:87`, `module-deploy.ts:628`) — the health path is the gap.

**The consumer writes somewhere else.** `lunacycle` writes to
`/tmp/lunacycle-smoke` and puts that path in the failure message. `/tmp` is
cleared on reboot, and the operator reading the alert is not on that host.

Decisions:

- Artifacts are written to `context.screenshotDir`. It is per-module, inside the
  module store, and survives a reboot. No new storage surface, no new config.
- The executor collects **every** file written during the run, not only the newest
  `.png`. A screenshot without the DOM and the observed request list is the least
  useful third of a post-mortem.
- The health path carries the artifact paths into the result so they reach the
  alert. `HealthCheckItem.details` already exists and already flows through
  alerting — no contract change needed for a consumer that wants to name the
  artifact itself; the framework-collected paths ride alongside on the result.
- **Retention: the last 5 runs per module, pruned on write.** A 15-minute monitor
  is ~96 runs a day; unbounded full-page screenshots on a management host is a
  disk-space alert waiting to happen (and celilo has a `disk_space` builtin check
  that would fire on it).
- **Artifacts are excluded from module backups.** They are ephemeral diagnostics.
  A backup that grows by a screenshot every fifteen minutes is a worse backup.

*Alternative considered:* routing artifacts through `celilo storage`
(local/S3, used for backups). Rejected — that surface exists for things that must
survive the host, and these are diagnostics for a host-local failure that an
operator reads within hours. Revisit if probes ever run off-box (D8), where
host-local stops meaning anything.

### D8: Probes keep running on celilo-mgr, uncapped, and here is the trigger to change that

celilo-mgr is a Raspberry Pi: 4 cores, 3784 MB RAM, Ubuntu 24.04 arm64. Today it
absorbs roughly 96 Chromium launches a day at ~3.6–5.4 s each, measured, with the
smoke check passing. One browser every fifteen minutes is not a capacity problem.

The structural risk is real but it is not here yet. `HEALTH_CHECK_CONCURRENCY = 4`
means that if four browser-using modules ever come due in the same sweep, four
Chromiums start at once — call it ~1 GB of RSS on a 3.7 GB box that also runs the
event-bus dispatcher, ansible and terraform. A platform service could pool and
cap that; N independent modules structurally cannot.

We are not building the cap now, for a reason that is worth stating rather than
hiding: **celilo cannot cap what it cannot identify.** A browser semaphore
requires knowing which hooks launch browsers, which requires a manifest
declaration, which is a schema change for one consumer. The lazy correct order
is to add the declaration *when the second consumer arrives* — at which point it
buys both the semaphore and conditional installation, and is justified by two
data points instead of zero.

**Trigger:** a second module that launches a browser on a watched monitor. The
work at that point is a `requires.management: [browser]`-shaped declaration, a
semaphore of 1–2 in `health-runner`, and D4's promotion to an audit category.

**On running probes off-box.** Worth naming because it looks attractive and is
not. Moving probes to a prober in `dmz` or `app` immediately re-introduces D5's
credential boundary — the prober would need each consumer's secrets — and adds a
system to deploy, monitor and back up, in order to relieve a load that is
currently one process every fifteen minutes. It also changes what the probe
*measures*: a check that runs from the management plane and one that runs from a
data-plane zone are different tests, and choosing between them is a real question
worth asking on its own merits, not as a capacity workaround. Trigger: measured
memory pressure on celilo-mgr, or a probe that must originate outside the fleet.

### D9: The pin is celilo's, and drift from it is a warning, not a failure

`celilo-mgmt`'s manifest carries the pinned Playwright version as a module
variable with a default. That is the single place the fleet's browser version is
declared, and it is what the Ansible install and the `current` symlink follow.

Under D2 a consumer's own client version no longer decides *which binary* runs,
so the skew that started this cannot recur as a hard failure. What remains is a
softer risk: a client several minor versions from the binary's build drives it
over a protocol that was versioned together. Usually fine; not guaranteed.

The guardrail, deferred to Phase 4 because it is cheap and not urgent: an audit
check comparing each module's bundled `playwright-core` version against the pin
and reporting `drift` when they are far apart. This is the same shape as the
existing `capability_abi` category, which already compares a module's bundled
`@celilo/capabilities` against the runtime — so it is a variation on a working
pattern rather than a new mechanism. It warns; it never blocks.

## Implementation plan

Four phases. Phases 1–2 are the defect fix and are worth landing alone; 3 and 4
are the value and the guardrail. See `tasks.md`.

1. **Provision** — `celilo-mgmt` installs and symlinks the pinned browser, fonts
   and OS deps. Nothing consumes it yet; nothing can break.
2. **Name it** — `resolveBrowserExecutable()` + `BrowserUnavailableError` in
   `@celilo/capabilities`; browser prerequisite in `system doctor`.
3. **Artifacts** — health path carries them, executor collects all of them,
   retention prunes them, backups exclude them.
4. **Guardrail** — pin-drift audit check. Optional.

Consumer adoption in `lunacycle` — passing `executablePath` at both launch sites,
guarding `launch()` (lunacycle#56), moving artifacts from `/tmp/lunacycle-smoke`
to `screenshotDir` — is a separate PR **on that repo**, sequenced after lunacycle
PRs #54 and #55 land. Three editors on `health-check.ts` and `smoke-handler.ts`
at once is how a conflict-free position stops being one.

## Testing strategy

- **Unit.** `resolveBrowserExecutable()` against an injected filesystem: resolves
  a present symlink, throws `BrowserUnavailableError` naming the fix when absent,
  when the target is missing, and when it is not executable. The prereq check
  against a fake runner. Retention pruning at the boundary (exactly 5 kept, 6th
  run evicts the oldest) — the off-by-one is the whole risk.
- **Integration.** A `health_check` hook whose artifacts land in `screenshotDir`
  reaches `HealthCheckResult`; a hook that writes three files gets three
  collected, not one. Golden files are not implicated (no generator change).
- **e2e (`cele2e`).** The management image is built by `build-infra`, so a browser
  installed by the `celilo-mgmt` role is provable there: assert the symlink
  exists and `--version` answers. Whether to bake the browser into the e2e
  management image is a real cost question (~170 MB per rebuild) — recommend a
  dedicated small test rather than adding it to every suite's image.
- **The gate we do not have.** Nothing in celilo's CI runs a browser today, and
  this change does not add one. It makes the *absence* of a browser detectable
  (D4) rather than testing browsers themselves. Saying so plainly beats a gate
  nobody has seen fail.

## Risks / trade-offs

- **~170 MB on every management host, including ones with no browser consumer.**
  Accepted, matching terraform and ansible, which are equally unconditional and
  equally unused by most fleets. Conditional install needs the declaration D8
  defers; buying it now for one consumer is the wrong order.
- **A protocol gap between a distant client and the pinned binary.** Real,
  unquantified, and strictly better than today's hard failure. D9's warning is
  the mitigation.
- **The design does not settle whether `chromium-1223` exists on celilo-mgr
  right now.** It could not be checked from here. It also stops mattering once
  D2 lands — `executablePath` removes revision-keyed resolution — but it does
  gate lunacycle PR #54 *today*, before any of this ships. That single `ls
  /root/.cache/ms-playwright` needs a shell the operator grants.
- **Declining D5 may be wrong.** If a second browser consumer arrives next month,
  the two will duplicate a token-injection and marker-wait pattern before the
  shared shape is extracted. That is a cheap mistake to make and an expensive one
  to pre-empt; the trigger is written down so it gets noticed.

## Critical files

| File | Why |
|---|---|
| `modules/celilo-mgmt/ansible/roles/celilo-mgmt/tasks/debian.yml` | Where terraform/ansible/docker install; where the browser joins them |
| `modules/celilo-mgmt/manifest.yml` | The pinned version, as a module variable |
| `packages/capabilities/src/browser.ts` (new) | `resolveBrowserExecutable()`, `BrowserUnavailableError` |
| `packages/capabilities/src/index.ts` | Export surface modules import from |
| `apps/celilo/src/system/prereqs.ts` | `PREREQUISITES`, `system doctor` |
| `apps/celilo/src/hooks/executor.ts:474,545` | `screenshotDir` creation, `findRecentScreenshot` → collect-all |
| `apps/celilo/src/services/health-runner.ts:175` | Where `hookResult.screenshotPath` is currently dropped |
| `apps/celilo/src/services/alerting/sweep-runner.ts:140` | Why a browser probe is not a `builtin_check` (D6) |
| `packages/capabilities/src/contracts.ts:52` | `HealthCheckItem.details`, the existing artifact carrier |
| `~/hobby/lunacycle/celilo/scripts/health-check.ts` | The consumer; the unguarded `launch()` (lunacycle#56) |
| `~/hobby/lunacycle/celilo/scripts/smoke-handler.ts` | The second launch site — a bus subscriber, not a hook (D2) |
| `~/hobby/lunacycle/scripts/smoke/spa-smoke.ts` | The real assertion surface; the yardstick for D5 |

## Related

- lunacycle PR #54 (client pin alignment, held pending this design), PR #55
  (smoke-path test harness), lunacycle#56 (unguarded `launch()`).
- celilo#881 — `scaffold_module` emits no `scripts/tsconfig.json`, which is why
  `lunacycle`'s hooks had never been typechecked. Not this change, but the same
  neighbourhood: module hook bundles are under-governed.
- celilo#879 / PR #883 generalises `ensureDnsIngressIp` → `ensureIngressIps` in
  `apps/celilo/src/templates/generator.ts`. Checked: no overlap. Nothing here
  touches the generator.
