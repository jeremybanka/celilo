# Tasks

Design decisions D1–D9 in `design.md` are proposed, not yet ratified. Nothing
below starts until the operator has read D5 (no probe capability) and D8 (no
concurrency cap) and agrees the answer is "provision the browser, do not build
the service".

Phases 1–2 are the defect fix and are independently shippable. Phase 3 is the
value. Phase 4 is optional.

## Phase 1 — provision the browser (D1)

- [x] 1.1 `modules/celilo-mgmt/manifest.yml` — add `playwright_version` (the
      fleet's single browser-version declaration) and `install_browser` (boolean,
      **default false**), modelled on `install_docker` / `install_terraform` at
      lines 116 and 123. Copy their description style: say plainly why it is off.
- [x] 1.2 `modules/celilo-mgmt/ansible/roles/celilo-mgmt/tasks/debian.yml` —
      install the pinned **`chromium-headless-shell`** with
      `PLAYWRIGHT_BROWSERS_PATH=/var/lib/celilo/browsers`, root-owned, readable by
      the `celilo` service user, behind `when: celilo_install_browser | bool`.
      Idempotent: skip when the pinned build is already present. Headless shell,
      not full Chromium — that is what celilo-mgr actually runs today and what the
      consumer already fetches (D1, reversed after measuring).
- [x] 1.3 Same file — `playwright install-deps` for the OS libraries, and a font
      package. Note celilo-mgr ALREADY has fontconfig + fonts-dejavu-core/mono
      (`fc-list` returns 8); the widely-quoted "no fonts at all" comment in
      `lunacycle`'s source is stale. This asserts a font on a freshly built host
      rather than fixing a live problem, and it matters for D7 (a screenshot with
      no glyphs is not worth retaining), not for anyone's assertion style.
- [x] 1.4 Same file — point `/var/lib/celilo/browsers/current/chrome` at the
      pinned build. The symlink is the contract (D1); a version bump is a flip.
- [x] 1.4b Same file — write `current/celilo-browser.json` recording the browser
      NAME, the FLAVOUR (`headless-shell` — what D1 provisions — vs `full`), the
      browser version, the pinned client version, the revision, a `schemaVersion`,
      and the `celilo-mgmt` version that wrote it. One source for
      the resolver (2.1), `system doctor` (2.4) and the drift audit (4.1); writing
      it at install time keeps all three read paths a file parse.
- [x] 1.5 `modules/celilo-mgmt/ansible/roles/celilo-mgmt/tasks/darwin.yml` —
      decide and implement or explicitly skip. A macOS management host is a
      development path; a clear "not provisioned here" beats a silent gap.
- [x] 1.6 Bump `modules/celilo-mgmt/manifest.yml#version` (minor — new
      backward-compatible behaviour). Module content changes take a manifest
      bump, NOT a changeset.
- [x] 1.7 Update `apps/celilo/CELILO_SUBSYSTEMS.md` — the browser runtime is a new
      management-host primitive with an entry point. Part of "done".

## Phase 2 — name it, and let the operator ask (D2, D3, D4)

- [x] 2.1 `packages/capabilities/src/browser.ts` — `resolveBrowser()` returning
      `{ browser, flavor, executablePath, browserVersion, playwrightVersion,
      revision }` from the symlink plus the descriptor, and
      `BrowserUnavailableError` carrying `reason: 'not_provisioned' | 'unusable'`
      (D3 — this discriminant is what keeps a default host from hard-failing) and a
      message that names the fix (enable `install_browser` and redeploy
      `celilo-mgmt`). Filesystem access injectable so it is unit-testable without a
      browser.
      **Classify from the BINARY, never from a directory existing** — a revision
      directory with no executable inside it is a real, hit-in-practice case that a
      path check calls "provisioned and fine" right up until launch.
- [x] 2.1b Same file — `moduleArtifactDir(modulePath, runKey)`, a pure path
      function returning a PER-RUN directory, and make `executor.ts:474` consume it
      instead of computing `<modulePath>/screenshots` inline. One definition of the
      module store's artifact layout, reachable from a bus subscriber (D2/D7), and
      the thing that makes retention meaningful for a consumer writing fixed
      filenames.
- [x] 2.2 Export both from `packages/capabilities/src/index.ts`. No
      `CapabilityRegistry` entry and no `KNOWN_CAPABILITY_NAMES` entry — this is a
      helper function, not a capability (D5).
- [x] 2.3 Unit tests: resolves a present symlink + descriptor; throws
      `not_provisioned` when nothing is installed; throws `unusable` when the
      target is missing, not executable, or the descriptor is unparseable; and
      **`unusable` — not `not_provisioned` — for a revision directory that exists
      with no binary in it.** The reason discriminant is the assertion that matters
      — a test that only checks "it threw" would not have caught the severity bug
      review found. Assert the message names the fix. `moduleArtifactDir` as a pure
      function, including that two run keys give two directories.
- [x] 2.4 `apps/celilo/src/system/prereqs.ts` — add a browser entry to
      `PREREQUISITES`, and a font check alongside it (D4: doctor is where fonts
      belong, not the consumer-facing record). Needs a second check kind:
      path-exists + executable + `--version`, rather than `command -v`. All three,
      for the directory-without-a-binary case. Keep it inside the existing table;
      do not fork a parallel mechanism.
      **Never call `chromium.executablePath()` here.** It reports the FULL browser
      while a headless launch opens the SHELL — measured disagreeing on one machine
      in one run — so on a shell-only host it would validate a path that does not
      exist while the binary that actually runs is fine. Leave the comment; this is
      the kind of thing someone "simplifies" later.
- [x] 2.5 `celilo system doctor` renders the new row with an actionable hint that
      names `install_browser`, reading its version from the descriptor. Verify
      against a host where the browser is deliberately absent — Rule 7.6, a gate
      nobody has seen fail is not a gate. Note the row must be present (and
      reported missing) on hosts where installation is off; the DECLARATION is
      unconditional even though the install is not.
- [x] 2.6 Changeset for `@celilo/capabilities` (minor — additive export) and
      `@celilo/cli` (minor — new doctor check). Read `.changeset/config.json`'s
      `ignore` list first; it is currently empty.

## Phase 3 — artifacts that reach the operator (D7)

- [x] 3.1 `apps/celilo/src/hooks/executor.ts` — replace `findRecentScreenshot`
      with a collect-all: every file written to `screenshotDir` during the run,
      not just the newest `.png`. A screenshot without the DOM and the observed
      requests is the least useful third of a post-mortem.
- [x] 3.2 `apps/celilo/src/hooks/types.ts` / `packages/capabilities/src/types.ts` —
      `HookResult` carries the collected artifact paths. Keep `screenshotPath` or
      replace it, but per Rule 3.9 do not leave both: delete the old field from the
      type and let the compiler enumerate the call sites
      (`hook-run.ts:87,113`, `module-deploy.ts:628`).
- [x] 3.3 `apps/celilo/src/services/health-runner.ts:175` — stop dropping the
      artifacts. Carry them into `HealthCheckResult` so they reach the alert. This
      is the one path that runs unattended every fifteen minutes and it is the one
      path that discards them.
- [x] 3.4 Retention by AGE (24h) plus a per-module size ceiling, pruned on write.
      NOT by run count: for a persistent failure the first artifact set carries the
      cause and later ones repeat it, so count-based pruning discards the useful
      one — at a 15m cadence, within about an hour. Test that a first-failure set
      survives a long streak, and that the size ceiling evicts oldest-first.
- [x] 3.5 Confirm artifacts are excluded from module backups, and make it so if
      they are not. A backup that grows by a screenshot every fifteen minutes is a
      worse backup.
- [x] 3.6 Changeset for `@celilo/cli` (patch or minor depending on 3.2's shape).

## Phase 4 — pin-drift guardrail (D9). Optional.

- [x] 4.1 An audit check comparing each module's bundled `playwright-core` against
      the `celilo-mgmt` pin, reporting `drift` when they are far apart. Compare
      REVISIONS, not version strings — each `playwright-core` states its own in the
      `browsers.json` inside the package (that is where 1193 and 1223 came from),
      so read it out of the bundle and never maintain a version→revision table.
      Mirror `capability_abi`, which already compares a bundled
      `@celilo/capabilities` against the runtime.
- [x] 4.2 It warns. It never blocks a deploy. Under D2 a distant client is a soft
      risk, not a hard failure.

## Not this change

- [ ] **Consumer adoption in `lunacycle`** — one PR carrying: `executablePath` at
      both launch sites; the lunacycle#56 guard in BOTH forms (the hook records a
      named `fail`; the subscriber, which has no check list, logs with the same
      detail — and in both files the dynamic `import('playwright-core')` comes
      inside the guard too, both branches FALL THROUGH rather than `return`, and a
      raw launch error after a successful resolve is `fail`/unusable); artifacts from the hardcoded `/tmp/lunacycle-smoke` in
      both files to `moduleArtifactDir()`; and the stale docblock in
      `smoke-handler.ts` that illustrates `timeout_ms: 120000` where the manifest
      says `90000`, plus the stale "no fonts at all, no /usr/share/fonts, no
      fontconfig" claim in `spa-smoke.ts` (celilo-mgr has fontconfig and DejaVu
      today; the `state: 'attached'` POLICY argument stands on its own and should
      stay). Separate PR, on that repo, sequenced AFTER lunacycle PRs #54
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

## Answered by measurement (was: open, needs the operator)

- [x] **Does `chromium-1223` exist on celilo-mgr? YES** — the operator granted a
      shell. `/var/celilo/.cache/ms-playwright/` holds
      `chromium_headless_shell-1193` (Chromium 140.0.7339.186) and
      `chromium_headless_shell-1223` (Chromium 148.0.7778.0); both execute. So
      **lunacycle PR #54 is safe on that box today.**
- [x] **How did it get there?** `/var/celilo/modules/lunacycle/package.json` — the
      module store holds the whole repo — carries
      `"postinstall": "playwright install chromium-headless-shell"` with
      `playwright-core ~1.60.0`. An operator-owned repo's postinstall runs on the
      management host. Not "nothing installs it"; something does, and no celilo
      contract knows.
- [x] **Filed as celilo#894** (out of scope here): a module's own `package.json`
      lifecycle scripts executing on celilo-mgr as a side effect of the module
      store holding the entire repository. That is the mechanism this change routes
      around rather than fixes, and #894 notes this change should land first or
      alongside — `lunacycle`'s browser currently depends on that postinstall.
