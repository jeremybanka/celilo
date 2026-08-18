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
- **Management-host tooling, and the pattern for adding to it.** `PREREQUISITES`
  in `apps/celilo/src/system/prereqs.ts` declares bun, ansible, ansible-galaxy,
  terraform, ssh, git, curl, unzip, each with per-package-manager install hints,
  checked by `celilo system doctor`. Installation is the `celilo-mgmt` Ansible
  role's job — and note carefully that the two tools installed from a THIRD-PARTY
  repository are **gated behind a manifest boolean defaulting to false**:
  `install_docker` and `install_terraform` (`modules/celilo-mgmt/manifest.yml:116,123`),
  each guarded in `debian.yml` by `when: celilo_install_… | bool`. Terraform is
  declared in `PREREQUISITES` — so `system doctor` reports its absence with a
  remedy — while the role installs it only on request, "off by default — a
  management box doesn't need it until it first provisions a container service".
  That is celilo's established shape for external-repo management tooling, and
  D1 follows it exactly.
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
browser. `celilo system doctor` does not know browsers exist.

### What is actually on celilo-mgr — measured, not inferred

The first two drafts of this document said the browser "arrived by a route
nothing records", because no agent could look. The operator granted a shell.
Looking changed three claims, so the measurements come first:

```
/var/celilo/.cache/ms-playwright/          owned celilo:celilo
  chromium_headless_shell-1193/   Jul 31   → Chromium 140.0.7339.186
  chromium_headless_shell-1223/   Aug  1   → Chromium 148.0.7778.0
  ffmpeg-1011/                    Jun 19
```

1. **Both revisions are present and both execute.** So the question that gated
   lunacycle PR #54 — does `chromium-1223` exist on that box — is **answered yes**.
   The pin bump is safe there today.
2. **They are `chromium_headless_shell`, not full `chromium`.** There is no full
   Chromium build on the box at all, and `chromium.launch()` under the bundled
   `playwright-core` 1.55.1 has been driving the shell successfully all along.
   D1's browser choice is corrected accordingly.
3. **The cache is the celilo SERVICE USER's**, `/var/celilo` being its home — not
   `/root`, not a human's. So it is not misplaced, which was the guess.

And the route is identifiable after all. The module store holds `lunacycle`'s
**whole repository**, not just its hook bundle, and that repository's root
`package.json` — present on the box at
`/var/celilo/modules/lunacycle/package.json` — carries:

```json
"postinstall": "playwright install chromium-headless-shell",
"playwright-core": "~1.60.0"
```

That is what put revision 1223 there on Aug 1, while the bundled hook copy stayed
at 1.55.1 → 1193 (installed Jul 31). So the honest statement is not "nothing
installs the browser". It is worse, and more interesting: **an operator-owned
repository's `postinstall` is executing on the management host**, satisfying a
dependency no celilo contract knows about. It happens to work, it happens to
fetch a compatible build, and nothing in celilo asked for it or would notice if
it stopped.

Three consequences, in increasing order of how much they should bother us:

1. **Unreproducible.** Rebuild the management host from the `celilo-mgmt` module
   — the documented path — and no browser appears. The check works only because a
   module's own repo happens to fetch one.
2. **Unverifiable.** There is still no command that answers "will the next browser
   check be able to start?" It took an operator-granted shell and a filesystem
   search to answer it once; `system doctor` does not cover it, and the celilo MCP
   surface accepts validated celilo argv only.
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
instinct: **celilo should own the browser the way it owns terraform.** Worth being
precise about what that means, because it is less than it sounds: celilo declares
terraform as a management-host prerequisite and reports its absence with a remedy,
while *installing* it only when asked (`install_terraform`, default false). The
browser is the same kind of thing and is absent from both halves — nothing
declares it and nothing installs it. Matching terraform is therefore the goal, not
a stronger claim than terraform makes for itself.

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
Docker, gated the same way they are: **`install_browser`, a manifest boolean
defaulting to false**, guarded by `when: celilo_install_browser | bool`. When it
is on, the role installs Playwright's own browser build at the pinned version,
its OS library dependencies, **and a font package**, into a root-owned shared
tree rather than any user's home directory.

```
/var/lib/celilo/browsers/                     PLAYWRIGHT_BROWSERS_PATH for the install
/var/lib/celilo/browsers/chromium_headless_shell-1223/…
/var/lib/celilo/browsers/current/chrome        → symlink to the pinned build's binary
/var/lib/celilo/browsers/current/celilo-browser.json   → what is installed (D2)
```

**Why gated rather than unconditional.** This is the question the design most
nearly got wrong. Unconditional installation is the tidier story and it is not
what celilo does: every management-host tool that comes from a third-party
repository — Docker CE, Terraform — is behind a manifest boolean defaulting to
false, while still being *declared* so `system doctor` names its absence. A
browser is ~170 MB pulled from an external CDN, which is squarely in that class.

The defect is not fixed by installing unconditionally; it is fixed by the
dependency becoming **declared, discoverable and reproducible**. Today the failure
is a mystery binary that nothing records and no command can ask about. After this
it is a `system doctor` row that says the browser is absent and names the flag
that installs it.

Being precise about the cost, since it is a real one: `PrerequisiteSpec`
(`apps/celilo/src/system/prereqs.ts:35`) has no notion of an optional tool, so a
declared browser reports as missing on every host that has not enabled it — with
an install hint, but still. That is already exactly what terraform does today
(declared, `minVersion: '1.6.0'`, and installed only when `install_terraform` is
set), so this change does not introduce the wart; it joins it. Adding an
`optional` flag to the table would be a reasonable follow-on for both tools at
once, and is deliberately not bundled here.

Four things are load-bearing here.

**A tree celilo owns, not a package manager's cache.** The guess here was that the
current binary sat in some human's home directory; measurement disproved it — it
is in `/var/celilo/.cache/ms-playwright`, the service user's own cache, correctly
readable by the account that runs hooks. The argument for moving it is therefore
not "it is in the wrong place" but **who owns the lifecycle**: a path under
`~/.cache` belongs to whichever `playwright install` last ran there, so its
contents are a side effect rather than a declared state, and today's contents are
precisely that side effect. A celilo-owned tree next to celilo's other state makes
it a thing the deploy asserts.

**A stable symlink, not a version-keyed path.** `/var/lib/celilo/browsers/current/chrome`
is the contract. Consumers never learn a revision number; celilo never has to
publish one; bumping the pin is a symlink flip that needs no consumer republish.

**A descriptor file next to the symlink.** The install writes
`current/celilo-browser.json` recording the browser name, the Playwright version,
the browser version, the revision, a `schemaVersion` and the `celilo-mgmt` version
that wrote it. It is the single source for three readers: the resolver
(D2), `system doctor` (D4), and the drift audit (D9). Writing it at install time
rather than shelling out to `--version` on every read keeps the read path a file
parse, and means the facts cannot disagree between those three.

**The real reason, found later and stronger than that one: the browser is not a
trustworthy narrator of its own identity.** Three independent ways it misreports,
each measured rather than reasoned:

1. `chromium.executablePath()` names the FULL browser while a default headless
   `launch()` opens the SHELL — they disagree on one machine in one run (D4).
2. A build directory can exist with **no binary inside it**, so anything deciding
   by path calls it installed right up until launch (D2).
3. `--version` **cannot distinguish the flavours at all**: a headless shell
   prints `Google Chrome for Testing 148.0.7778.96`, identical to a full
   Chrome-for-Testing build — and the string is not even stable across platforms,
   since celilo-mgr's linux-arm64 non-cft build prints `Chromium 148.0.7778.0`.

Install time is the only moment anyone actually knows what was put there. The
descriptor records it then because nothing can reconstruct it afterwards.

**`chromium-headless-shell`, not full Chromium — reversed after measuring.** The
first draft chose full Chromium, calling the consumer's headless-shell
`postinstall` "a mismatch worth removing rather than reproducing". That was
written without looking at the box. There is no full Chromium on celilo-mgr; both
installed builds are headless shells, and `chromium.launch()` has been driving one
successfully in production the whole time. Provisioning full Chromium would
therefore *change* what works rather than preserve it, and would do so on a
3.7 GB Pi where the shell is the smaller and better-evidenced choice. Provision
what is demonstrably working.

**The ceiling this accepts**, stated rather than discovered later: the headless
shell cannot run headed. `HookContext.debug` is documented as "Run in debug mode
(e.g., Playwright headless: false)", and the archived `namecheap-api` module used
exactly that for a visible browser. On a headless management host reached over
SSH that capability has no user, so the trade is easy — but it is a real
narrowing, and a consumer needing headed Chromium, PDF rendering or extensions is
the trigger to provision the full build alongside. That trigger is *assertable*
rather than discovered by crash, because the record carries `flavor` (D2).

Measured against the real consumer rather than assumed: review drove every
operation `runSpaSmokeCheck` performs through an explicit `executablePath` against
a headless shell — context with `ignoreHTTPSErrors`, `addInitScript`, the request
observer, `goto`, `waitForResponse`, `waitForSelector` in both `attached` and
`visible` states, `page.screenshot()` producing a real PNG, `page.content()`. All
passed. The screenshot mattering most, since D7 depends on it.

On the two packages that ride along: `playwright install-deps` pulls the OS
libraries (it needs root and apt — both available in an Ansible task), and a font
package.

**Why fonts, twice corrected.** The premise everyone was working from — including
`lunacycle`'s own source comment, which says celilo-mgr has "no fonts installed at
all, no /usr/share/fonts, no fontconfig" — **is stale.** The box today has
`fontconfig`, `libfreetype6`, `fonts-dejavu-core` and `fonts-dejavu-mono`, and
`fc-list` returns 8 faces. So the vivid version of this argument (zero glyphs,
every text node a zero-size box, a present element reported `hidden`) does not
describe the current host, and neither does its successor (a screenshot that is a
blank rectangle). Both were true when that comment was written; neither is now.

What survives is smaller and still worth the line: a *freshly built* management
host has whatever the base image ships, which is not guaranteed to include a text
face, and D7's artifacts are only worth retaining if a screenshot has glyphs in
it. So the role asserts a font package rather than assuming one — cheap
insurance, honestly labelled, and no longer load-bearing for anybody's assertion
style. `lunacycle` should keep `state: 'attached'` regardless, for the reason its
comment gives second: visibility is the e2e suite's job, not a production health
check's.

*Alternatives considered.* **Distro Chromium via apt** — on Ubuntu 24.04 arm64
(what celilo-mgr runs) `chromium` is a snap-only transitional package;
confinement and a service-account launch make that a poor fit for unattended
execution. **A container** — celilo-mgr has docker, but a container adds an image
to pull, a runtime to keep healthy, and a networking hop, to run a process that
already runs fine. **Install on first use** — a lazy download that fails
unattended, during a health check, is the failure this change exists to prevent.

### D2: The seam is `resolveBrowser()` in `@celilo/capabilities`, not a hook-context field

```ts
// packages/capabilities/src/browser.ts
export interface ProvisionedBrowser {
  browser: 'chromium';         // only value today; costly to add once callers destructure
  flavor: 'headless-shell' | 'full';   // D1 provisions the shell; see below
  executablePath: string;
  browserVersion: string;      // e.g. '133.0.6943.16'
  playwrightVersion: string;   // the version celilo pinned and installed with
  revision: string;            // e.g. '1223'
}
export function resolveBrowser(): ProvisionedBrowser;  // throws BrowserUnavailableError
export function moduleArtifactDir(modulePath: string, runKey: string): string;
export class BrowserUnavailableError extends Error {
  readonly reason: 'not_provisioned' | 'unusable';     // D3
}
```

Consumers call it and pass the path through:

```ts
const browser = await chromium.launch({ executablePath: resolveBrowser().executablePath });
```

**Why a record and not just the path.** A consumer may legitimately depend on a
browser version or a feature that arrived in one — the operator raised exactly
this in review. Returning the descriptor D1 writes costs nothing (it is one file
parse either way) and means a module can assert what it needs and fail with a
sentence an operator can act on, instead of failing later inside Playwright with
one an operator cannot. celilo still hands out *facts*, not a browser; the D2
boundary is unchanged.

**What the record deliberately omits.** Nothing about headless-vs-headed, channel,
or launch flags — those are the consumer's business, and putting them here would
be handing out a browser rather than facts. Also nothing about fonts: the only
consumer that could use such a flag has argued *against* making the assertion it
would unlock (D7), and the party who actually needs to know fonts are present is
the operator reading a screenshot, so it belongs in `system doctor` (D4) rather
than in a record consumers read.

**`flavor`, which D1's reversal made necessary.** Consumer review caught this and
it is the last real hole: once celilo provisions a headless shell, nothing in the
record distinguishes that from a full Chromium. A consumer needing headed mode
would pass `headless: false`, fail inside Playwright, and land in the `unusable`
branch — **a failing check on a correctly-provisioned host**, blaming the browser
for what is actually a capability mismatch. That is D3's severity bug again in a
smaller key: two different situations collapsed into one because the record cannot
tell them apart. One field fixes it, and it gives D1's stated trigger ("a consumer
needing full Chromium is the trigger to provision it alongside") something a
consumer can assert on instead of discovering by launch failure.

**A hard constraint on how the resolver decides.** It MUST NOT conclude
"provisioned" from a directory existing. Review hit the counterexample by
accident: a revision directory present with no binary inside it, which reports as
installed to anything checking by path and then fails at launch —

> `browserType.launch: Executable doesn't exist at …/chromium_headless_shell-1223/…`

A resolver that classified `not_provisioned` vs `unusable` by directory presence
would call that "provisioned and fine" right up until launch. It resolves through
the symlink target being present, executable, and described.

The descriptor file carries a `schemaVersion` and the `celilo-mgmt` version that
wrote it. Three readers and a writer that is an Ansible role certain to change is
exactly the shape that regrets not having one.

**Why a function and not `HookContext.browserExecutablePath`.** This was the
design's first instinct and it is wrong, in a way that is worth recording because
`HookContext.debug` and `HookContext.screenshotDir` sit right there looking like
the obvious extension point.

`lunacycle` has two launch sites and only one of them is a hook.
`celilo/scripts/smoke-handler.ts` imports `defineHandler` from
`@celilo/event-bus/handler`, not `defineHook` from `@celilo/capabilities` — so it
is not that its `HookContext` is empty, it is that **no `HookContext` exists on
that path at all**. It is a different framework. Its own docblock says why:

> "Secrets + config aren't injected by the bus dispatcher (the hook runner's
> privilege model doesn't extend to subscriber subprocesses), so the handler
> shells out to `celilo module {config,secret} get` …"

A field on `HookContext` could never have reached it. A function both sites can
import serves both, needs no injection, and is trivially testable. The same
asymmetry drives `moduleArtifactDir()` in D7 — the subscriber cannot reach
`context.screenshotDir` for the same reason it cannot reach an executable path.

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

### D3: "No browser here" and "the browser is broken" are different severities

**This decision changed after review, because D1's gating broke it.** The first
draft said any unusable browser is a *failing* check. That was defensible while
D1 installed unconditionally — "absent" then genuinely meant "something is
broken". Once `install_browser` defaults to false, absent is the NORMAL state,
and a single severity produces a regression on every default host.

The consumer review traced it precisely, and celilo's own contract makes it worse
than it first looks. `lunacycle` throws on any failing item
(`celilo/scripts/health-check.ts:194`), and celilo maps `any fail → unhealthy →
the module stays INSTALLED` while `any warn, no fail → degraded → still VERIFIED`
(`openspec/specs/module-health-checks/spec.md`). So a one-severity rule would take
a working module from VERIFIED to permanently-INSTALLED on any host that had not
flipped a flag it never knew about. Today that case degrades to `warn` on purpose:

> `addCheck('smoke_spa', 'warn', 'playwright-core not available on celilo CLI host: …')`

That existing behaviour — "this host is not equipped for browser checks, say so
and carry on" — is correct and must survive.

So the resolver distinguishes two states, because they call for two different
operator actions:

| state | means | severity |
|---|---|---|
| `not_provisioned` | no browser was ever installed here | non-fatal; name the flag |
| `unusable` | one was installed and no longer works — dangling symlink, not executable, missing libs | failing |

`BrowserUnavailableError` carries `reason: 'not_provisioned' \| 'unusable'`. Note
this is a *different* distinction from the one D3 already asked for: "no browser
on this host" vs "the page did not render" separates infrastructure from
application, which is necessary and not sufficient. Severity is decided by
never-installed vs installed-and-broken, and only the second is a regression.

(When the per-module declaration D8 defers eventually arrives, a module that has
declared it needs a browser can promote `not_provisioned` to a failure for itself.
That is the right eventual home for the policy and it needs two consumers to
justify. Until then, non-fatal preserves what works.)

The rest of D3 is unchanged. `resolveBrowser()` throwing is only half the
contract: the consumer must catch it and report it attributably rather than
letting it escape, because celilo's own contract (`module-health-checks`: "a run
that could not execute reports nothing about the checks") deliberately reports
nothing per-check when a hook dies — correct behaviour for an unreachable system,
and exactly what turns an escaped browser error into an unattributable
module-level alert.

So the requirement is on the consumer side and belongs in the spec. It needs
**two clauses**, because the two call sites have different output surfaces and a
single clause is unsatisfiable on one of them:

- **In a hook**, which aggregates named checks: bring the launch inside the same
  guard as the assertions and report `fail` with the resolver's message.
- **In a bus subscriber**, where there is no check list and the only output is a
  job status: catch with the same detail, log it, and let the checks that do not
  need a browser still run.

The second clause is not hypothetical tidiness. `smoke-handler.ts` has the same
defect in a worse form than the hook does: its dynamic `import('playwright-core')`
is unguarded too (the hook at least wraps its loader and degrades to a `warn`),
there is no `addCheck` on that path at all, and `max_attempts: 1` means no retry.
In both files the API and WebSocket smokes sit *after* the browser block, so a
launch failure silently takes them with it — which is the part an operator would
most want to still have. lunacycle#56 covers both forms; its scope was widened
during this review.

**A launch failure after a successful resolve is `unusable`.** The consumer's
guard necessarily spans two error families: `resolveBrowser()` throws the typed
error, and `chromium.launch()` throws a raw Playwright `Error` (missing OS
libraries, seccomp, OOM, or a half-installed binary). Sweeping everything
non-typed into the failing branch is correct — a browser the resolver approved
that then will not start IS one that has stopped working — but it has to be
stated, or an implementer will reasonably wonder whether a raw launch error
should be reclassified. It should not.

**The other checks must still run — but whether `return` breaks that depends on
the call site, and this document originally over-generalised it.** The claim was
"in both files the API and WebSocket smokes sit after the browser block, so
`return` inside the guard silently takes them with it". That is true of ONE of
the two files, and implementation measured which:

- `smoke-handler.ts` — the browser block is **inline in the handler body**, with
  the API and WebSocket smokes after it in the same function. A `return` there
  does take them with it. This is the case the warning was written for.
- `health-check.ts` — `runSpaSmoke` is its **own async function** (line 401),
  awaited by the caller before `runApiSmokeCheck` (186) and `runWsSmokeCheck`
  (193). A `return` inside it exits only that function and the caller proceeds.
  The existing `return` in the `loadChromium` catch is therefore harmless, and
  the defect there was only ever the uncaught throw.

The requirement is the OUTCOME — checks that do not need a browser still run —
not the absence of a `return`. Stated as a blanket rule it would send an
implementer to restructure a function that is already correct.

**And the subscriber still has to fail.** The spec says a consumer with no check
list logs the failure with the same detail; it does not say what the job status
should be, which left a real gap. Logging and then completing normally would make
a broken SPA smoke report success — worse than the bug. The shape that satisfies
both: log, fall through so the API and WebSocket smokes run, then **throw at the
end**, so the job status stays honest and a success line is never emitted after a
failure.

The `BrowserUnavailableError` type exists to make both guards easy to write
correctly — a consumer can distinguish "no browser on this host" from "the page
did not render", and within the first, `not_provisioned` from `unusable`, all
without string-matching. Review implemented both guards against this shape and
confirmed it reads cleanly.

### D4: `system doctor` learns about the browser

`PREREQUISITES` (`apps/celilo/src/system/prereqs.ts:80`) is a list of management-host
binaries with per-package-manager install hints, surfaced by `celilo system
doctor`. The browser joins it.

It needs one small extension: every current entry is checked with `command -v
<name>` plus a version flag, and the browser is checked by testing that
`/var/lib/celilo/browsers/current/chrome` exists, is executable, and reports a
version. That is a second check *kind* in the same table, not a new subsystem.

**The check probes the provisioned path directly, and must never ask Playwright
what browser it would use.** `chromium.executablePath()` reports the FULL browser
while a default `headless: true` launch resolves the SHELL — measured, they
disagree on the same machine in the same run. On a host like celilo-mgr, where no
full Chromium exists at all, asking Playwright would validate a path that is not
there while the binary that actually runs is fine: a red check on a working
system, or with the polarity reversed, a green one on a file nobody opens. Stated
here so nobody later "simplifies" the check into asking the client.

For the same reason the check is **exists AND executable AND reports a version**,
not a path test. Review hit the concrete failure: a revision directory present
with no binary inside it, which satisfies a path check and then fails at launch.

The check also reports whether a text font is present, because that is what
decides whether a retained screenshot (D7) is readable and there is no reason for
a consumer-facing record to carry it (D2).

This turns consequence 2 above into a command, and it took an operator-granted
shell plus a filesystem search to answer it once by hand. It matters more once D3
makes a not-provisioned browser non-fatal: the check itself goes quiet on an
unequipped host, so **`system doctor`'s row becomes the only place an operator
learns the browser is missing** — which is the right place, and worth saying out
loud rather than leaving implicit.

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

- Artifacts are written to the module's artifact directory: `context.screenshotDir`
  in a hook, and `moduleArtifactDir(modulePath)` from `@celilo/capabilities`
  anywhere else. It is per-module, inside the module store, and survives a reboot.
  No new storage surface, no new config.
- **The subscriber needs the second form for the same reason it needs
  `resolveBrowser()` (D2)** — it has no `HookContext`, so `screenshotDir` is not
  reachable there. `lunacycle` currently hardcodes `SPA_ARTIFACT_DIR =
  '/tmp/lunacycle-smoke'` in *both* files, deliberately matched so "whichever path
  fails, the artifacts land in the same place". That instinct is right and the
  destination is wrong; a shared resolver keeps the instinct and fixes the
  destination.
- **The executor consumes the same function.** It computes
  `<modulePath>/screenshots` inline today (`executor.ts:474`). One definition, or
  the module store's layout is encoded in two places that can drift.

- The executor collects **every** file written during the run, not only the newest
  `.png`. A screenshot without the DOM and the observed request list is the least
  useful third of a post-mortem.
- The health path carries the artifact paths into the result so they reach the
  alert. `HealthCheckItem.details` already exists and already flows through
  alerting — no contract change needed for a consumer that wants to name the
  artifact itself; the framework-collected paths ride alongside on the result.
- **The framework hands out a per-run directory; the consumer keeps its
  filenames.** Retention means nothing until something namespaces per run, and
  review found this genuinely ambiguous — `lunacycle` writes FIXED names
  (`spa-failure.png` / `.html` / `.requests.txt`) into one directory, overwriting
  every run, and comments that this is deliberate. Both sides could reasonably
  assume the other namespaces, and today neither does. It is the framework's job:
  the executor already brackets the run, so `context.screenshotDir` — and
  `moduleArtifactDir(modulePath, runKey)` for a subscriber — resolves to a per-run
  subdirectory. The consumer changes nothing, and its "the interesting artifact is
  always the most recent failure" instinct stays true *within* a run.
- **Retention is by AGE, not by count.** The first draft said "the last 5 runs".
  At a 15-minute cadence that is seventy-five minutes, and it prunes the wrong
  end: for a persistent failure — the normal case, since a broken deploy stays
  broken — the FIRST artifact set carries the original cause, and runs 2..N are
  the same wall re-hit. Count-based pruning keeps the five least informative sets
  and discards the one worth having, within about an hour of the incident
  starting. That is the `/tmp` problem in a new form: durable across a reboot, not
  durable across breakfast, while the operator reads the alert hours later either
  way.

  So: **retain 24 hours**, with a total-bytes ceiling per module as the backstop
  (~96 runs a day of full-page screenshots on a management host is a `disk_space`
  alert waiting to happen, and celilo has a builtin check that would fire on it).
  Age keeps the first failure of any streak shorter than a day, needs no
  streak-tracking state, and stays a pure function of mtime.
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
requires knowing which CONSUMING MODULES launch browsers, which requires a
manifest declaration, which is a schema change for one consumer. The lazy correct
order is to add it *when the second consumer arrives*, justified by two data
points instead of zero.

Note this is a different declaration from D1's `install_browser`, and the two are
easy to conflate. `install_browser` is management-module configuration answering
"does THIS HOST have a browser" — an operator's statement about a machine. The
deferred one answers "does THIS MODULE need one" — an author's statement about
code, which is what a scheduler would need in order to serialise them, and what
would let installation become automatic rather than operator-flipped.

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
declared; the Ansible install and the `current` symlink follow it, and the
descriptor file records what actually landed. A module that depends on a
particular browser version or feature reads it through `resolveBrowser()` (D2)
and can assert on it directly — so "what is on this box" is answerable by the
consumer at runtime, by the operator via `system doctor`, and by the audit below,
all from the same file.

Under D2 a consumer's own client version no longer decides *which binary* runs,
so the skew that started this cannot recur as a hard failure. What remains is a
softer risk: a client several minor versions from the binary's build drives it
over a protocol that was versioned together. Usually fine; not guaranteed.

The guardrail, deferred to Phase 4 because it is cheap and not urgent: an audit
check comparing each module's bundled `playwright-core` against the pin and
reporting `drift` when they are far apart. It should compare **revisions, not
version strings** — the revision is what actually has to match a build, and each
`playwright-core` states its own in the `browsers.json` inside the package (that
is where 1193 and 1223 came from). Reading it out of the bundle keeps the audit
honest and means nobody maintains a version→revision table that will rot. Like
D4, it reads the bundle and the descriptor, never `chromium.executablePath()` —
that reports the full browser regardless of what a headless launch would open. This is the same shape as the
existing `capability_abi` category, which already compares a module's bundled
`@celilo/capabilities` against the runtime — so it is a variation on a working
pattern rather than a new mechanism. It warns; it never blocks.

## Implementation plan

Four phases. Phases 1–2 are the defect fix and are worth landing alone; 3 and 4
are the value and the guardrail. See `tasks.md`.

1. **Provision** — `celilo-mgmt` installs and symlinks the pinned browser, fonts
   and OS deps. Nothing consumes it yet; nothing can break.
2. **Name it** — `resolveBrowser()`, `moduleArtifactDir()` and
   `BrowserUnavailableError` in `@celilo/capabilities`; browser prerequisite in
   `system doctor`.
3. **Artifacts** — health path carries them, executor collects all of them,
   retention prunes them, backups exclude them.
4. **Guardrail** — pin-drift audit check. Optional.

Consumer adoption in `lunacycle` — passing `executablePath` at both launch sites,
guarding `launch()` (lunacycle#56), moving artifacts from `/tmp/lunacycle-smoke`
to `screenshotDir` — is a separate PR **on that repo**, sequenced after lunacycle
PRs #54 and #55 land. Three editors on `health-check.ts` and `smoke-handler.ts`
at once is how a conflict-free position stops being one.

## Testing strategy

- **Unit.** `resolveBrowser()` against an injected filesystem: resolves a present
  symlink and descriptor, throws `BrowserUnavailableError` naming the fix when the
  symlink is absent, when its target is missing, when it is not executable, and
  when the descriptor is missing or unparseable. `moduleArtifactDir()` as a pure
  path function. The prereq check against a fake runner. Retention pruning at the
  boundary (exactly 5 kept, 6th run evicts the oldest) — the off-by-one is the
  whole risk.
- **Integration.** A `health_check` hook whose artifacts land in `screenshotDir`
  reaches `HealthCheckResult`; a hook that writes three files gets three
  collected, not one. Golden files are not implicated (no generator change).
- **e2e (`cele2e`) — and what `install_browser: false` buys here.** The operator
  asked in review whether this works the same way in e2e, guessing it might come
  in through the celilo apt. It does not, and the answer is worth spelling out
  because it is the main reason D1 is gated.

  The e2e management image is baked by `build-infra` running `install.sh` inside
  a vanilla container (`packages/e2e/docker/Dockerfile.management`), and that
  script installs celilo with `bun add -g @celilo/cli` routed to the
  **npm-registry-sim**, not from apt. (`e2e/tests/bootstrap-apt.test.ts` and the
  apt-repo-sim cover the `.deb` path separately.) So the browser does not arrive
  with the image either way — it would arrive when `celilo-mgmt` is *deployed as
  a module*, which `modules/celilo-mgmt/e2e/celilo-mgmt-deploy.test.ts` does.

  And that is where an unconditional install would have been a genuine problem
  rather than a slow one: the e2e topology is a faithful simulation with no real
  internet, which is precisely why npm-registry-sim, apt-repo-sim and
  celilo-website-sim exist. `playwright install chromium` reaches an external CDN.
  Unconditional, the celilo-mgmt deploy suite would either fail or have to be
  given real egress — and giving it real egress is the prohibited cheat, not the
  fix. With `install_browser: false` the suite is untouched, for the same reason
  Docker CE's and Terraform's installs are untouched today.

  Covering the install itself in e2e therefore needs a browser-download simulator
  (Playwright honours a download-host override, so it is the same shape as the
  sims that already exist). That is real work for one install step and it is
  **deferred, not forgotten** — trigger: the browser becoming load-bearing for a
  celilo-shipped module rather than an operator-owned one.
- **The gate we do not have.** Nothing in celilo's CI runs a browser today, and
  this change does not add one. It makes the *absence* of a browser detectable
  (D4) rather than testing browsers themselves. Saying so plainly beats a gate
  nobody has seen fail.

## Risks / trade-offs

- **`install_browser` defaults to false, so the defect is not fixed until an
  operator flips it.** The honest cost of matching the Docker/Terraform pattern.
  Mitigated by the half that is unconditional: the browser is *declared*, so
  `system doctor` names its absence and the remedy on any host that needs it.
  Trading a silent mystery binary for a loud documented switch is the whole point;
  a default-on switch would additionally have broken the e2e simulation.
- **A protocol gap between a distant client and the pinned binary.** Real,
  unquantified, and strictly better than today's hard failure. D9's warning is
  the mitigation.
- **Three claims in the first two drafts were wrong, and all three were things
  the authors could not check.** Whether `chromium-1223` was present (it is);
  whether the browser was a full Chromium (it is a headless shell); whether the
  host had fonts (it does). Each was reasoned from a plausible source — a code
  comment, a `postinstall` line, the absence of a record — and each was wrong.
  The operator granting one shell resolved all three in minutes. The risk this
  leaves behind is not any of those facts; it is that **the design's remaining
  unmeasured claims were arrived at the same way.** The ones worth checking before
  Phase 1 lands are `playwright install-deps`' behaviour on arm64 Ubuntu 24.04,
  and whether the headless shell tolerates being launched by a client several
  minors from its own build (today: 1.55.1 driving revision 1193, working).
- **Declining D5 may be wrong.** If a second browser consumer arrives next month,
  the two will duplicate a token-injection and marker-wait pattern before the
  shared shape is extracted. That is a cheap mistake to make and an expensive one
  to pre-empt; the trigger is written down so it gets noticed.

## Critical files

| File | Why |
|---|---|
| `modules/celilo-mgmt/ansible/roles/celilo-mgmt/tasks/debian.yml` | Where terraform/ansible/docker install; where the browser joins them |
| `modules/celilo-mgmt/manifest.yml` | The pinned version, as a module variable |
| `packages/capabilities/src/browser.ts` (new) | `resolveBrowser()`, `moduleArtifactDir()`, `BrowserUnavailableError` |
| `packages/e2e/docker/Dockerfile.management` | Why the e2e image never carries the browser (Testing Strategy) |
| `modules/celilo-mgmt/manifest.yml:116,123` | `install_docker` / `install_terraform` — the gating pattern D1 follows |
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
