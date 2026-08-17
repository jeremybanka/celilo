# Managed browser runtime

## Why

celilo runs one browser-driven check in the whole fleet. `lunacycle`'s
`health_check` hook launches Chromium on celilo-mgr every 15 minutes, navigates
the deployed SPA as an authenticated user, and asserts it rendered data it had
to fetch. It works. It has worked all day.

Nothing installs the browser it uses.

`lunacycle`'s hook bundle depends on `playwright-core`, which by design ships no
browser binaries. Its `chromium.launch()` passes no `executablePath`
(`celilo/scripts/health-check.ts:405`, `celilo/scripts/smoke-handler.ts:95`), so
resolution falls through to Playwright's revision-keyed cache —
`~/.cache/ms-playwright/chromium-<revision>`, where the revision is a property of
the CLIENT version:

| `playwright-core` | expects |
|---|---|
| 1.55.1 (what ships in the `.netapp` today) | `chromium-1193` |
| 1.60.0 (what the repo root pins) | `chromium-1223` |

`celilo/scripts/package.json` has no `postinstall`. The module's manifest
declares no browser. `celilo system doctor` reports bun, ansible, terraform, ssh,
git, curl and unzip, and knows nothing about browsers. Whatever Chromium is on
celilo-mgr arrived by a route nothing in this repo records — which means it is
not reproducible on a rebuilt management host, not verifiable before it is
needed, and not survivable across a client bump.

That bump is the live risk. Aligning `lunacycle`'s two pins (lunacycle PR #54)
changes which directory `launch()` looks in. If `chromium-1223` is not on that
box, every 15-minute check and the deploy verification that gates VERIFIED both
break — and they break badly, because the `launch()` call sits outside the
hook's guards (lunacycle#56), so the failure escapes as an unnamed exception
rather than a failed `smoke_spa` item. `lunacycle` has `auto_upgrade` disabled
right now specifically to hold this, and the intent is to re-enable it.

So the operator's question — *should playwright be a platform service?* — has a
real defect underneath it, and the defect is not the one the framing suggests.
It is not that modules manage their own Playwright. It is that **nobody manages
the browser**.

## What Changes

The answer splits, because the question is two questions with different answers.

**The browser RUNTIME becomes celilo's, because it is management-host tooling.**
celilo-mgr already gets ansible, terraform, git, curl and (conditionally) docker
installed by the `celilo-mgmt` role, and `system doctor` already asserts they are
present. A browser belongs in exactly that list and is missing from it.

- **`celilo-mgmt` installs one pinned Chromium** into a shared, root-owned tree
  (`/var/lib/celilo/browsers`), with its OS library dependencies and a minimal
  font package, and points a stable symlink at it:
  `/var/lib/celilo/browsers/current/chrome`. The symlink is the contract; a
  version bump is a symlink flip.
- **`resolveBrowserExecutable()` in `@celilo/capabilities`** returns that path or
  throws a typed `BrowserUnavailableError` naming the fix. Callers pass the result
  as `executablePath`, which bypasses revision-keyed resolution entirely — so a
  client-version bump stops being able to move the browser out from under a
  consumer. It is a plain function, not a hook-context field, because
  `lunacycle` has two launch sites and only one of them is a hook (the other is
  an event-bus subscriber subprocess, which gets no `HookContext`).
- **`system doctor` gains a browser prerequisite**, so "the browser is missing" is
  something an operator finds by asking, not by a 3am page.

**The probe API does NOT become celilo's, because there is one consumer and its
assertions are application-shaped.** No capability, no fourth builtin check. See
D5 and D6.

**Failure artifacts get somewhere durable to live**, because that is most of the
value and it is already half-built: `HookContext.screenshotDir` exists and the
executor already collects a screenshot from it, but `health-runner.ts:175` drops
`hookResult.screenshotPath` on the floor, so nothing a health check writes
reaches the alert. `lunacycle` writes to `/tmp/lunacycle-smoke` instead — cleared
on reboot, and named in an alert an operator reads from their laptop.

## Impact

- **Affected specs:** new `browser-runtime`. `module-health-checks` gains an
  artifact requirement.
- **Affected code:** `modules/celilo-mgmt/ansible/roles/celilo-mgmt/tasks/`
  (install), `modules/celilo-mgmt/manifest.yml` (the pin),
  `packages/capabilities/src/` (the resolver + error, registry-free),
  `apps/celilo/src/system/prereqs.ts` (doctor), `apps/celilo/src/services/health-runner.ts`
  and `apps/celilo/src/hooks/executor.ts` (artifact carry + retention).
- **No celilo schema change.** No new table, no migration, no new capability, no
  new hook name, no manifest schema change.
- **No flag day for `lunacycle`.** Everything here is additive; the module keeps
  working unchanged and adopts `resolveBrowserExecutable()` when it is ready.

## What this deliberately does not build

A `browser_probe` capability, a fourth `builtin_check`, a probe daemon, a
shared browser pool, or an off-box prober. Each is argued and declined in
`design.md` (D5, D6, D8) with the trigger that would change the answer. The
honest summary: there is one consumer, the hard part of a shared-probe API is a
credential boundary that does not exist today, and every one of those designs
costs more than the defect it would fix.
