# wellspring menu bar — tasks

> Small. The expensive parts of a macOS menu bar app — Xcode, signing,
> notarization, bundling, updates — are all avoided by rendering into SwiftBar.
> What remains is a tier split, a formatter and a plugin file.

## 1. The quick tier

- [x] 1.1 Split `gatewayRung` into its state-only half (default route present,
      ARP-cache resolution) and its probing half. `linkFindings`,
      `addressFindings`, `resolverRung` and `overlayFindings` are already pure
      over `SystemState`; `postureRung` runs only local commands and is quick
      despite being async
- [x] 1.2 Add a `quick` evaluation to `runReport` that runs only those, and add
      `rungsEvaluated` / `rungsSkipped` to the report so the distinction is in
      the data rather than inferred by a surface
- [x] 1.3 `ws --quick` — useful on its own as a sub-second `ws`
- [x] 1.4 Test that the quick evaluation issues NO off-host probe. Assert on the
      commands actually spawned, not on the absence of a finding — a rung that
      probes and discards the result would pass the weaker check
- [x] 1.5 Test that the quick evaluation still produces the configuration
      findings that have caught real faults: the DHCP divergence, the
      overlay-supplied resolver outranking the configured one, a tunnel down,
      and `wg-quick` imposing a resolver

## 2. Coverage, stated honestly

- [x] 2.1 Four icon states, not three: `fault`, `warn`, `clear` (full ladder
      passed recently) and `partial` (quick tier passed, expensive rungs not
      run). `clear` and `partial` must be visually distinct
- [x] 2.2 Record when the full ladder last completed, and surface its age
- [x] 2.3 Test that a passing quick tier does NOT render as a passing full run.
      This is the requirement everything else bends around — a green icon that
      silently covers five unevaluated rungs is the failure the whole tool
      exists to prevent, at the surface read fastest and most often

## 3. `ws --menubar`

- [x] 3.1 Render the report in SwiftBar's plugin format from the SAME `Report`
      every other surface uses
- [x] 3.2 Lead with the root cause; list findings beneath, marked as the report
      marks them (`↯` / `✎`), with suppressed ones dimmed and attributed
- [x] 3.3 `↯` remediations are CLICKABLE — this replaces the WireGuard GUI, and
      one-click toggling is what it replaces. `✎` ones are not: no captured
      inverse, no click. The line is "is there a way back", not "is there a
      prompt"
- [x] 3.4 `ws undo` as a first-class menu item. One click to act, one click to
      reverse — which is the whole reason clicking is acceptable, and something
      the WireGuard app does not offer at all
- [x] 3.5 `ws remediate <finding-key>` — the non-interactive entry point the
      menu invokes. It MUST reuse `performAction`, so the inverse is persisted
      before the mutation and the mutation is refused if that write fails
- [x] 3.6 Extend `surfaces.test.ts` to cover it: no recomputed suppression, no
      recomputed root cause, no filtered finding list, no locally-defined glyphs

> **Open, and NOT resolved by §3:** whether a tunnel started via `ws remediate`
> persists. A tunnel was observed disappearing seconds after being started that
> way, `detached: true` was added in response, and the observation then turned
> out to be confounded — the operator was shutting it down by hand each time,
> because bringing it up rewrites DNS to a resolver unreachable from their
> current network and cut their internet. There may never have been a bug.
> Confirming needs a deliberate window on the home LAN where a live tunnel costs
> nothing. Until then the clickable tunnel remediations are UNVERIFIED end to
> end, even though every layer beneath them is tested.

## 4. The plugin

- [x] 4.1 A plugin file with a one-minute filename interval and
      `<swiftbar.refreshOnOpen>true</swiftbar.refreshOnOpen>`, running `--quick`
      on every refresh reason — the full ladder is a menu item, never a
      side effect of opening the menu
- [x] 4.2 An install path that does not assume a checkout — the plugin must
      reference an installed `ws`, and fail legibly in the menu if it cannot
      find one
- [x] 4.3 README: the SwiftBar prerequisite, what the four icon states mean, and
      that the tick is local-only by design

## 5. Observation

- [x] 5.1 The periodic evaluation records observations into the store, so the
      grace window reflects continuous observation rather than sampling at the
      moments an operator happened to run the tool — this falls out of the tick
      being the plugin's ONLY tier: it is the same `runReport`, which folds
      every run's keys into the store. Covered by `src/observation.test.ts`
      rather than assumed, since "it happens to work today" is not a
      requirement anything would defend
- [x] 5.2 Make store writes atomic (temp file + rename). The tick and an
      interactive run can write concurrently; last-write-wins loses at most one
      `lastSeen`, which is acceptable — a torn file is not. One `writeAtomic`
      for all THREE files that had this shape (store, undo stack, fleet cache),
      not just the one named here
- [x] 5.3 Test that a fault becomes actionable across the grace window without
      an operator running the tool

> **Found while doing §5:** the test suite was writing the OPERATOR'S REAL
> STORE. `runReport` saves unconditionally, so every test that evaluated a
> fixture machine folded its findings into `~/.local/state/wellspring/` —
> `gateway:192.0.2.1/check:l2`, a TEST-NET-1 address that exists nowhere but in
> `test-fixtures/`, was sitting in the real store. A unit test could start the
> grace window for a fault on a real network. Fixed at the root:
> `WELLSPRING_STATE_DIR`, pointed at a temp directory by a `bunfig.toml`
> preload, so no test can forget — including one written next year.

## 6. Close-out

- [x] 6.1 Changeset for `@celilo/wellspring`
- [x] 6.2 `bun test src/`, `bunx tsc --noEmit`, `bunx biome check ./src`, and
      build-and-run the binary
- [x] 6.3 `openspec validate wellspring-menubar`

## Deferred, deliberately

Notifications. A one-minute tick makes change-triggered notification feasible
for the first time and `herdr` already exposes `notification show` — but which
changes deserve to interrupt someone is a different question, and a tool that
answers it badly is muted permanently after about three bad notifications. See
[design.md](./design.md) § Deferred.
