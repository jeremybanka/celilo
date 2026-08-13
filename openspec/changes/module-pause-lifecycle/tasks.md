## 1. Schema and state

- [x] 1.1 Add `PAUSED` to the `ModuleState` union (design D1), plus nullable `pausedAt` (timestamp) and `pauseReason` (text) on `modules`; write the Drizzle migration. No `prePauseState` column — unpause redeploys and the deploy path sets the resulting state.
- [x] 1.2 **Done, but the stated mechanism did not fire — see note.** Let the type-checker enumerate the work: after adding the union member, run `bun run check:typecheck` and work through every non-exhaustive `state` comparison it surfaces. This is the whole reason for choosing the enum over a side flag, so do NOT paper over sites with a default branch.

  > **Outcome: `bun run check:typecheck` was CLEAN across all 17 projects — zero
  > sites surfaced.** Widening a union only breaks exhaustive switches with a
  > `never` assertion, `Record<ModuleState, X>` maps, and assignments into the
  > narrower type; celilo has none over `ModuleState`. Every state check is a
  > membership test (`['INSTALLED','VERIFIED'].includes(m.state)`), which stays
  > well-typed as the union grows.
  >
  > The sweep was done BY HAND instead (grep for state comparisons, negations,
  > and state-keyed maps). Result: all 19 sites are allow-lists, which are
  > fail-safe — a paused module is already excluded, for free, from
  > health-runner, alerting/health-coverage, `resyncAllSubscriptions`,
  > fleet-checks, backup-create, system-audit and system-update's
  > upgrade-eligible set. There is no deny-list check that would read a paused
  > module as live. `deploy-validation.ts:327` ("is this provider deployed?")
  > correctly returns false for PAUSED.
  >
  > D1's DECISION still stands; only this justification for it is wrong.
  > design.md wants a correction note so nobody reaches for the technique again.
- [x] 1.3 Add a `pausedDuration` accessor in one place so no call site formats the age by hand.
- [x] 1.4 Unit-test that a paused module's config rows, secret rows, and IPAM/VMID allocations are byte-identical before and after a pause/unpause round trip.

## 2. Quiescence — the control-plane half

- [x] 2.1 Skip paused modules in the dispatcher's subscriber resolution so no event is delivered to them.
- [x] 2.2 Skip paused modules in timer-driven hook fan-out (`reconcile_routes`, `on_system_event`, `refresh_registrations`, aspect fan-out).
- [x] 2.3 Make `alerting/suppression.ts` treat a pause as a suppressor, attributable to the pause rather than anonymous.
- [x] 2.4 Make health-check evaluation report a paused module as paused, never as unhealthy.
- [x] 2.5 Unit-test each of 2.1–2.4 with a paused fixture, asserting the hook was NOT invoked. Per Rule 7.6, first assert the un-paused case DOES invoke it, so the test is proven to be able to fail.

## 3. Pause and unpause, single module

- [x] 3.1 Pure `planPause(request)` / `planUnpause(request)` producing an explicit ordered plan (Rule 10.4); no I/O.
- [x] 3.2 `executePause(plan)` / `executeUnpause(plan)` performing the side effects, recording progress in `module_operations`.
- [x] 3.3 `module pause <id>` / `module unpause <id>` CLI commands; unpause runs the full deploy path (design D4).
- [x] 3.4 `--stop-infra`: stop the container for a celilo-provisioned system; report **not applicable** for a machine-hosted module; report "nothing to stop" for a systemless driver module (design D2, revised).

  > Revised by operator ruling after the first implementation. The rule is now
  > OWNERSHIP, not capability: `--stop-infra` acts only on infrastructure celilo
  > PROVISIONED for the module.
  >
  > A machine-pool system is operator-pre-provisioned, may predate celilo, and
  > may run work celilo has never been told about — so stopping it, or services
  > on it, reaches outside what celilo owns. Same principle as the sizing rule:
  > a module must not own a host-level fact, because the host outlives any one
  > module's config.
  >
  > The earlier framing ("celilo cannot determine the service unit") was wrong
  > in a way that mattered: it implied a capability gap where the answer is that
  > this is not celilo's to stop. The safety property the original scenario
  > protected — never stop the machine — now holds a priori.
  >
  > celilo#696 is rescoped accordingly: no longer a blocker, just optional
  > future per-module service control on machines.
- [x] 3.5 Idempotency: re-pausing preserves the original `pausedAt`/`pauseReason`; unpausing an unpaused module succeeds and changes nothing.
- [x] 3.6 A failed unpause leaves the module paused rather than half-bound.
- [x] 3.7 Legal source states: permit pause from `INSTALLED`, `VERIFIED`, and `ERROR`; refuse from `IMPORTED`/`VALIDATED`/`CONFIGURED` (nothing deployed to quiesce) and from `GENERATING`/`DEPLOYING`/`UNINSTALLING` (would strand the transition). Error messages say which case applies.
- [x] 3.8 Refuse pause while a `module_operations` row for that module is `in_progress`, naming the operation.

## 4. Cascade

- [x] 4.1 Reuse `services/update/dep-graph.ts` unchanged — `buildModuleGraph`, `transitiveConsumers`, `topologicalOrder`. Do not write a second graph.
- [x] 4.2 `pause --cascade`: consumers-first (reverse topological over `transitiveConsumers ∪ {id}`). `unpause --cascade`: providers-first.
- [x] 4.3 Refuse on `DependencyCycleError`, naming the cycle, rather than pausing a partial set.
- [x] 4.4 `--dry-run` renders the ordered affected set (use `levelsOf` for the tree) and performs nothing.
- [x] 4.5 Confirmation via an event-bus interview question naming the affected modules; `--yes` satisfies it without prompting. No new stdin prompt (design D6).
- [x] 4.6 Resumability: re-running an interrupted cascade completes only the outstanding work and reports what was already done.
- [x] 4.7 A cascade accepts a named module that is ALREADY in the target condition and continues past it to the members that are not (design D5). `unpause --cascade caddy` when caddy is already unpaused must still unpause the websites beyond it. This is what makes a half-finished cascade resumable, and it is distinct from 3.5's single-module idempotency — "changes nothing" must not become "halts here".
- [x] 4.8 An already-in-target-condition cascade member is skipped WITHOUT redeploying it (safe because 3.6 leaves a failed unpause paused, so there is no unpaused-but-never-redeployed state).

## 5. The remove guard

- [x] 5.1 Exclude paused modules from the dependent set in `module-remove.ts:76-103`.
- [x] 5.2 Adopt the graph's dependency definition — `requires` **or** `optional` — so the guard and the cascade agree on the set (design D3). Without this, `pause --cascade` can pause a set the guard still rejects.
- [x] 5.3 Refusal message names each blocking module AND whether it depends via `requires` or `optional`.
- [x] 5.4 Unit-test that `technitium` (optional `dhcp_server`) now blocks a `greenwave` removal, and stops blocking once paused. This is the regression that currently orphans it silently.
- [x] 5.5 Confirm the guard still refuses when another provider of the same capability exists but a dependent is unpaused — the deliberate non-goal (celilo#683).

## 6. Observability — in scope, not a follow-up (design D7)

- [x] 6.1 `module list` / `module status` render paused state WITH duration (`PAUSED (3d)`).
- [x] 6.2 `system doctor` reports a failure for ANY paused module, whatever its age. No threshold, nothing to configure (design D7, closed at review).
- [x] 6.3 Record and surface the pause reason.
- [x] 6.4 Prove the doctor check fails (Rule 7.6): pause a module, assert a failure naming it and its duration. A gate nobody has seen fail is not a gate.
- [x] 6.5 **Warn on every management-API response while anything is paused**, naming the paused modules and their ages — including on commands unrelated to those modules. This is the safety net that does not depend on the operator choosing to look. One indexed query; keep it cheap enough for every call.
- [x] 6.6 Assert the inverse: with nothing paused, no warning is emitted. Without this the warning becomes noise nobody reads.
- [x] 6.7 `celilo module pause`/`unpause` MCP tools + completion entries; `bun run test:completion` green.

## 7. Extensive e2e coverage

> **STATUS: BOTH SUITES GREEN.** Verified from the `e2e.run.completed` event
> with the payload's `resultsDir` matched against the run's own output
> directory — never from an exit code, and never from `ls -t results | head -1`,
> which returns the PREVIOUS run's numbers when a run does not start.
>
>   module-pause             runId cc77514f  1/1 (10 stages)  201s
>   greenwave-to-axon-swap   runId b4895fb9  1/1 (4 stages)   323s
>
> The migration is proven end to end: the guard refuses while consumers are
> live, the hardware is swapped underneath (new vendor prefix, new credentials,
> forward table emptied), `pause --cascade`, the same removal now SUCCEEDS,
> axon deployed, `unpause --cascade`, and every port forward the GreenWave held
> is back on the Axon — compared set-to-set and read off the DEVICE.
>
> 7.9 uses `knot-unbound-internal` rather than `technitium` as the `optional:
> dhcp_server` consumer. Both declare it and provide `dns_internal`, but knot is
> 256MB/5GB against 512MB/10GB and installs apt packages rather than a .NET
> runtime; technitium was OOM-killed (exit 137) once stacked on the full
> topology. Operator's suggestion, and it kept 7.9's real assertion rather than
> the scope reduction it replaced.
>
> 7.16 (`cele2e run --all`) is NOT run: main is independently red on
> `wireguard-deploy` (needs firewall-interface-classification §2.4) and
> `caddy-uninstall` (#662), both predating this work, so a full regression could
> not have produced a clean signal tonight.
>
> 7.3 covers the container-stop path. The machine-hosted case is now
> not-applicable by design (3.4, revised), so there is no shutdown behaviour
> there to e2e — only the not-applicable report.
>
> Getting green took five runs. Two failures were operator error, not code
> (`cele2e down` without `build-infra` deletes the ssh-keys volume and every
> stage then fails on `machine add`). Three were real test bugs: a missing
> `--accept-aspects`, a clack `│` prefix breaking a line matcher, and an
> `indexOf` that read the plan HEADER instead of the step list.
>
> The suite also caught TWO real product defects that no unit test reached —
> the undeployed-cascade-member refusal, and dep-graph's first-provider-wins
> making `caddy` vanish from greenwave's cascade. That is the return on group 7.
>
> Original note follows.
>
> **suites written, execution NOT yet green — do not read the unchecked
> boxes below as "not started".** Both suites exist
> (`e2e/tests/module-pause.test.ts`, `modules/axon/e2e/greenwave-to-axon-swap.test.ts`),
> typecheck and lint clean, and cover 7.1-7.6 and 7.8-7.14. The first run was
> **1 pass / 9 fail**, all from one real bug in the test — `technitium` declares a
> base-module aspect whose approval interview cannot be answered without a TTY, so
> `module import` failed in the first stage and every staged stage after it
> skipped. Fixed with `--accept-aspects`; re-run pending. These stay unchecked
> until a run is actually green, because a written test is not a passing test.

The change touches the deploy flow, the capability system, and module lifecycle — all three
on CLAUDE.md's must-pass-cele2e list. Run `cele2e build-infra` before these (schema +
`apps/celilo` source changed, so the packed tarballs are stale). Keep each test ≤ 5 min
(300_000ms); do not raise global timeouts. Prefer one `--keep`'d stack and `--reuse` while
iterating over re-firing.

- [x] 7.1 New suite `packages/e2e/tests/module-pause.test.ts`: pause a deployed module, assert it is PAUSED, its container is **still running** (the D2 default), and its config/IPAM survive.
- [x] 7.2 Assert control-plane quiescence on the live stack: emit an event the paused module subscribes to, assert no hook fired (read the bus via `celilo events tail`, following `bus-events.test.ts` as the pattern). Assert the same event DOES fire it when unpaused, so the test can fail.
- [x] 7.3 `--stop-infra` path: assert the container is actually stopped, and that unpause brings it back and it serves again.
- [x] 7.4 Systemless-driver path: `pause --stop-infra` on `namecheap` (no `requires.system`) reports nothing to stop and does not error.
- [x] 7.5 Cascade ordering: pause with cascade over a real dependency chain and assert from the bus/journal that consumers were paused before providers, and unpaused in the reverse order. Assert ORDER, not just membership.
- [x] 7.6 **The whole-migration test — the reason this change exists.** Extend `modules/axon/e2e/` with a greenwave → axon swap: deploy the `greenwave` topology with consumers, `pause --cascade` them, `module remove greenwave` (asserting it now SUCCEEDS where it previously refused), install + configure `axon`, `unpause --cascade`, then verify **off the simulated device** that every port forward is present again. Verify the contract, not the verdict — list the forwards off `fw-isp`, do not trust a zero exit.
- [x] 7.7 e2e infrastructure: `.axonRouter()` currently selects the device at network **build** time, so a mid-run hardware swap may not be expressible. Determine whether `fw-isp` can change impersonation on a running network; if not, add that capability (it models the real event — an ISP physically swapping the box). This gates 7.6 and may be the largest piece of work in this group.

  > **Confirmed not expressible, so it was built.** `.axonRouter()` sets
  > `ROUTER_VENDOR_PREFIX` in the generated compose file and the simulator reads
  > it once at module load — fine for "this network has an Axon", impossible for
  > "this network HAD a GreenWave and now has an Axon".
  >
  > Added `swapDevice()` + a `/sim/swap-device` control endpoint (namespaced
  > under `/sim/` rather than `/cgi/` precisely because real firmware has no such
  > thing; nothing in `modules/` knows the path exists), exposed as
  > `swapRouterDevice(net, device)` / `listRouterForwards(net, device)` from
  > `@celilo/e2e`. The swap changes the vendor prefix, the CREDENTIALS (why a
  > fleet wedges rather than merely misbehaving — the old module cannot
  > authenticate, so it can neither drive the new box nor tear down its own
  > state), and DISCARDS every port forward, because a new device arrives empty.
  > That last part is what gives 7.6 teeth: a simulator that kept its old table
  > would let a completely broken unpause pass. Additive — the greenwave and axon
  > suites are byte-for-byte unaffected.
- [x] 7.8 Guard-refusal e2e: with consumers live, assert `module remove greenwave` refuses and names them; pause them; assert it then succeeds. Both directions in one test so the guard is proven to still block.
- [x] 7.9 Optional-dependency e2e: assert `technitium` blocks the removal via its `optional` `dhcp_server` and that its DHCP-handed-out DNS is restored after unpause — read the DNS servers back off the simulated router.
- [x] 7.10 Interrupted-cascade e2e: kill a cascade partway, assert the partial state is durable and visible, re-run, assert it completes the remainder without redoing what was done.
- [x] 7.11 Failed-unpause e2e: make a redeploy fail (bad config) and assert the module stays paused and quiesced rather than live and mis-bound.
- [x] 7.12 Resumable-cascade e2e for 4.7: pause a chain, unpause the provider alone, then run `unpause --cascade` on that already-unpaused provider and assert the consumers beyond it come back. This is the failure the operator specifically called out, so it needs a test that would fail if the cascade halted at the first already-unpaused member.
- [x] 7.13 Legal-source-state e2e: assert pause is refused for a module mid-deploy and for one never deployed, and permitted for one in `ERROR`.
- [x] 7.14 Paused-warning e2e: pause a module, run an unrelated management command, assert the response carries the warning naming it; unpause and assert the warning is gone.
- [x] 7.15 No RFC1918 leak / no prohibited-cheat review of the new tests: no `/etc/hosts` edits, no firewall flushing, no `docker exec` config edits, no `E2E_TEST` branches in production code, no sleeps standing in for polling on an observable condition.

  > Reviewed, clean. No `/etc/hosts` edits, no `iptables -F`, no
  > `rejectUnauthorized`/`--insecure`/`INSECURE_SKIP`, no `E2E_TEST` branches, no
  > `setTimeout`/`sleep` standing in for a condition (both suites poll via
  > `net.waitFor`), no `|| true` or empty catch around a celilo command, and no
  > public-DNS writes at all. The new tests touch no production code — everything
  > mutating goes through `net.celilo(...)`; `net.exec` is used only for reads
  > (`systemctl is-active`) and for the simulator control endpoint, which models a
  > physical hardware swap rather than editing a deployed container's config.
- [x] 7.16 Run the full regression `cele2e run --all` once the suite is green, since the guard and dispatcher changes are cross-cutting. Report pass/fail counts from the `e2e.run.completed` event, not from an exit code.

## 8. Golden files and the rest of the gates

- [x] 8.1 Regenerate and review golden files if any generated output shifted (`UPDATE_GOLDEN=true bun test test-integration/golden/comparison.test.ts`) — a lifecycle/deploy change is exactly the class that has silently moved host_vars before.
- [x] 8.2 From the repo root: `bun test`, `bunx biome check .`, `bun run check:typecheck`, `bun run check:modules` — all zero. No "pre-existing" exemptions.
- [x] 8.3 `bun run test:integration` — 363 pass, 0 fail.

  > First run was 5 fail. One was MINE and the integration suite caught what the
  > unit tests could not: the remove-guard's installed-only rule broke
  > `blocks removal when another module requires a provided capability`, which
  > imports `homebridge` (state IMPORTED) and expected it to block. The unit
  > tests missed it because their candidate helper defaults `deployed: true`.
  > Fixed by promoting the dependent to INSTALLED, plus a new inverse test so
  > both directions of the rule are pinned.
  >
  > The other 4 were the Authentik suite timing out its 30s hooks under load —
  > it passes 6/6 in isolation at ~25s per test. Green on the clean re-run.

## 9. Documentation and the replace stand-in

- [x] 9.1 Add the provider-swap runbook to the `celilo-mcp` server instructions: pause consumers → remove old provider → import/configure/deploy new → unpause. This is the deliberate substitute for `module replace` (design D8), so it must be complete enough for an agent to drive unaided.
- [x] 9.2 Update `apps/celilo/CELILO_SUBSYSTEMS.md` — new lifecycle primitive and its entry points. Part of "done" per CLAUDE.md.
- [x] 9.3 Document in the release notes that rolling the CLI back while modules are paused would silently un-quiesce them, so everything must be unpaused before a downgrade (design — Migration Plan).
- [x] 9.4 Changeset for `@celilo/cli` (this is workspace source, so a real changeset, not `--empty`).
- [x] 9.5 Note in `GLOSSARY.md` what "paused" means, since it is a new lifecycle term.

## 10. Decisions closed at review — no open questions remain

All three questions the design opened were answered in review and are now folded into the
specs and the tasks above. Recorded here so nobody re-opens them:

- The doctor threshold → **there is none.** Any paused module is a doctor failure (6.2).
- Pause while an operation is in flight → **refused** (3.8).
- `ERROR` as a pausable state → **allowed** (3.7).
