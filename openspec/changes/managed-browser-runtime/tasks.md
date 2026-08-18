# Tasks

Design decisions D1–D9 in `design.md` are proposed, not yet ratified. Nothing
below starts until the operator has read D5 (no probe capability) and D8 (no
concurrency cap) and agrees the answer is "provision the browser, do not build
the service".

Phases 1–2 are the defect fix and are independently shippable. Phase 3 is the
value. Phase 4 is optional.

## Phase 1 — provision the browser (D1)

- [ ] 1.1 `modules/celilo-mgmt/manifest.yml` — add `playwright_version` (the
      fleet's single browser-version declaration) and `install_browser` (boolean,
      **default false**), modelled on `install_docker` / `install_terraform` at
      lines 116 and 123. Copy their description style: say plainly why it is off.
- [ ] 1.2 `modules/celilo-mgmt/ansible/roles/celilo-mgmt/tasks/debian.yml` —
      install the pinned browser with `PLAYWRIGHT_BROWSERS_PATH=/var/lib/celilo/browsers`,
      root-owned, readable by the `celilo` service user, behind
      `when: celilo_install_browser | bool`. Idempotent: skip when the pinned build
      is already present.
- [ ] 1.3 Same file — `playwright install-deps` for the OS libraries, and
      `fonts-liberation` so headless Chromium draws glyphs. Without the fonts,
      every text node has a zero-size box and a present element reports `hidden`.
- [ ] 1.4 Same file — point `/var/lib/celilo/browsers/current/chrome` at the
      pinned build. The symlink is the contract (D1); a version bump is a flip.
- [ ] 1.4b Same file — write `current/celilo-browser.json` recording the browser
      version, the pinned client version and the revision. One source for the
      resolver (2.1), `system doctor` (2.4) and the drift audit (4.1); writing it
      at install time keeps all three read paths a file parse.
- [ ] 1.5 `modules/celilo-mgmt/ansible/roles/celilo-mgmt/tasks/darwin.yml` —
      decide and implement or explicitly skip. A macOS management host is a
      development path; a clear "not provisioned here" beats a silent gap.
- [ ] 1.6 Bump `modules/celilo-mgmt/manifest.yml#version` (minor — new
      backward-compatible behaviour). Module content changes take a manifest
      bump, NOT a changeset.
- [ ] 1.7 Update `apps/celilo/CELILO_SUBSYSTEMS.md` — the browser runtime is a new
      management-host primitive with an entry point. Part of "done".

## Phase 2 — name it, and let the operator ask (D2, D3, D4)

- [ ] 2.1 `packages/capabilities/src/browser.ts` — `resolveBrowser()` returning
      `{ executablePath, browserVersion, playwrightVersion, revision }` from the
      symlink plus the descriptor, and `BrowserUnavailableError` carrying a message
      that names the fix (enable `install_browser` and redeploy `celilo-mgmt`).
      Filesystem access injectable so it is unit-testable without a browser.
- [ ] 2.1b Same file — `moduleArtifactDir(modulePath)`, a pure path function, and
      make `executor.ts:474` consume it instead of computing
      `<modulePath>/screenshots` inline. One definition of the module store's
      artifact layout, reachable from a bus subscriber (D2/D7).
- [ ] 2.2 Export both from `packages/capabilities/src/index.ts`. No
      `CapabilityRegistry` entry and no `KNOWN_CAPABILITY_NAMES` entry — this is a
      helper function, not a capability (D5).
- [ ] 2.3 Unit tests: resolves a present symlink + descriptor; throws when the
      symlink is absent, when its target is missing, when the target is not
      executable, and when the descriptor is missing or unparseable. Assert the
      message names the fix, not just the path. `moduleArtifactDir` as a pure
      function.
- [ ] 2.4 `apps/celilo/src/system/prereqs.ts` — add a browser entry to
      `PREREQUISITES`. Needs a second check kind: path-exists + executable +
      `--version`, rather than `command -v`. Keep it inside the existing table;
      do not fork a parallel mechanism.
- [ ] 2.5 `celilo system doctor` renders the new row with an actionable hint that
      names `install_browser`, reading its version from the descriptor. Verify
      against a host where the browser is deliberately absent — Rule 7.6, a gate
      nobody has seen fail is not a gate. Note the row must be present (and
      reported missing) on hosts where installation is off; the DECLARATION is
      unconditional even though the install is not.
- [ ] 2.6 Changeset for `@celilo/capabilities` (minor — additive export) and
      `@celilo/cli` (minor — new doctor check). Read `.changeset/config.json`'s
      `ignore` list first; it is currently empty.

## Phase 3 — artifacts that reach the operator (D7)

- [ ] 3.1 `apps/celilo/src/hooks/executor.ts` — replace `findRecentScreenshot`
      with a collect-all: every file written to `screenshotDir` during the run,
      not just the newest `.png`. A screenshot without the DOM and the observed
      requests is the least useful third of a post-mortem.
- [ ] 3.2 `apps/celilo/src/hooks/types.ts` / `packages/capabilities/src/types.ts` —
      `HookResult` carries the collected artifact paths. Keep `screenshotPath` or
      replace it, but per Rule 3.9 do not leave both: delete the old field from the
      type and let the compiler enumerate the call sites
      (`hook-run.ts:87,113`, `module-deploy.ts:628`).
- [ ] 3.3 `apps/celilo/src/services/health-runner.ts:175` — stop dropping the
      artifacts. Carry them into `HealthCheckResult` so they reach the alert. This
      is the one path that runs unattended every fifteen minutes and it is the one
      path that discards them.
- [ ] 3.4 Retention: keep the last 5 runs per module, prune on write. Test the
      boundary (5 kept, the 6th evicts the oldest) — the off-by-one is the risk.
- [ ] 3.5 Confirm artifacts are excluded from module backups, and make it so if
      they are not. A backup that grows by a screenshot every fifteen minutes is a
      worse backup.
- [ ] 3.6 Changeset for `@celilo/cli` (patch or minor depending on 3.2's shape).

## Phase 4 — pin-drift guardrail (D9). Optional.

- [ ] 4.1 An audit check comparing each module's bundled `playwright-core` against
      the `celilo-mgmt` pin, reporting `drift` when they are far apart. Mirror
      `capability_abi`, which already compares a bundled `@celilo/capabilities`
      against the runtime — a variation on a working pattern, not a new mechanism.
- [ ] 4.2 It warns. It never blocks a deploy. Under D2 a distant client is a soft
      risk, not a hard failure.

## Not this change

- [ ] **Consumer adoption in `lunacycle`** — one PR carrying: `executablePath` at
      both launch sites; the lunacycle#56 guard in BOTH forms (the hook records a
      named `fail`; the subscriber, which has no check list, logs with the same
      detail — and in both files the dynamic `import('playwright-core')` comes
      inside the guard too, and the API/WS smokes move so a browser failure cannot
      take them with it); artifacts from the hardcoded `/tmp/lunacycle-smoke` in
      both files to `moduleArtifactDir()`; and the stale docblock in
      `smoke-handler.ts` that illustrates `timeout_ms: 120000` where the manifest
      says `90000`. Separate PR, on that repo, sequenced AFTER lunacycle PRs #54
      and #55. Three editors on `health-check.ts` and `smoke-handler.ts` at once is
      how a conflict-free position stops being one.
- [ ] **A browser-probe capability or builtin check.** Declined in D5/D6. Trigger:
      a second module whose browser assertions substantially overlap the first's.
- [ ] **A browser concurrency semaphore or a manifest browser declaration.**
      Declined in D8. Trigger: a second module launching a browser on a watched
      monitor.
- [ ] **Off-box probe execution.** Declined in D8. Trigger: measured memory
      pressure on celilo-mgr, or a probe that must originate outside the fleet.

## Deferred, with triggers (see design.md)

- [ ] **A browser-download simulator for e2e.** With `install_browser: false` the
      e2e suites are untouched, so nothing here needs one. Covering the INSTALL in
      e2e would — the topology has no real internet by design, and giving it egress
      is the prohibited cheat rather than the fix. Playwright honours a
      download-host override, so it is the same shape as npm-registry-sim /
      apt-repo-sim. Trigger: the browser becoming load-bearing for a
      celilo-shipped module rather than an operator-owned one.

## Open, needs the operator

- [ ] Does `chromium-1223` exist on celilo-mgr today? One `ls
      /root/.cache/ms-playwright`. It does not block this design — D2 makes
      revision-keyed resolution irrelevant — but it gates lunacycle PR #54 right
      now, before any of this ships. No agent here can run it: the celilo MCP
      surface accepts validated celilo argv only.
