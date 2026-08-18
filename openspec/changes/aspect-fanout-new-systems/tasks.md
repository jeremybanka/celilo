## 1. Prove the defect first (Rule 7.6)

- [x] 1.1 Write the e2e suite BEFORE the fix, provisioning through the proxmox simulator
      (repo policy celilo#891 — model on `e2e/tests/container-service-deploy.test.ts`;
      `machine add` cannot express "created after the provider deployed" the same way).
      Stage it: deploy the aspect provider, then deploy a module that provisions a system
      afterwards, then assert that system's `/etc/resolv.conf` names the fleet resolver.
- [x] 1.2 **Done, but NOT the way this task described — see note.** Run it against
      unmodified `main` and watch the new-system direction fail.

  > The rig runs the celilo CLI from the WORKING TREE, so the implementation was
  > already live by the time the first run reached stage 4. That run therefore
  > measured the fix, not the baseline. The clean-tree baseline is run
  > separately, from a worktree at `origin/main` with only the test file added,
  > and its output goes in the PR body. Recorded here because the trap is not
  > obvious: "I ran the suite before writing the fix" is not the same as "the
  > suite ran against code without the fix", and the run gives no sign of the
  > difference.
- [x] 1.3 Add the reverse ordering to the same suite: system first, provider second — the
      `on_install` path, which must stay green throughout.

## 2. Verify coverage against the host, store nothing (design D6)

- [x] 2.1 Add `check?: boolean` to `executeAnsible`'s options, appending `--check`. One
      argument; do not build a second execution path.
- [x] 2.2 Parse the per-host `PLAY RECAP` line (`<host> : ok=N changed=N ... skipped=N`)
      into `{ host, changed, skipped, failed, unreachable }`. One regex over output celilo
      already receives. Unit-test it against real recap text including a host with
      `skipped>0`.
- [x] 2.3 `verifyAspectCoverage({ db })` in `aspect-runner.ts`: for each installed,
      **unpaused** module with an approved+consented aspect, take `planAspectFanOut`'s
      target set and run the aspect in check mode, classifying each host per design D6 —
      `changed=0,skipped=0` applied / `changed>0` missing / `skipped>0` **unknown**. No new
      table, no migration — the entitled set is derived from the rows that already decide
      the fan-out.
- [x] 2.4 **`skipped>0` must never classify as applied.** Unit-test that specifically: a
      recap with zero changes and non-zero skips returns unknown with the stated reason
      ("the role has tasks check mode cannot evaluate"), not applied. This is the unsafe
      direction — a confidently clean answer about an unconverged host — and it is the
      whole reason the classification is not a boolean.
- [x] 2.5 Unit-test that the entitled set equals `planAspectFanOut`'s plan (same zone
      filter, same `api_only` skip) and that a paused provider is excluded from
      application but still reported as entitled.

## 3. Scope a fan-out to specific systems

- [x] 3.1 Add `onlyHostnames?: string[]` to `planAspectFanOut`'s options, applied to both
      the machine-pool and container_service target sets. Unit-test that it intersects with
      `excludeHostnames` and never widens the plan.
- [x] 3.2 Thread it through `runAspectFanOut` / `AspectRunOptions`.

## 4. The inbound entry point

- [x] 4.1 `reconcileAspectsForSystems({ systems, db, trigger })` in `aspect-runner.ts`:
      for each installed module with a `base_module_aspect`, check approval exactly as
      `maybeRunAspectForTrigger` does (approved → run; denied → skip; no approval /
      scope changed → interview), then run it scoped to the systems whose zone the aspect
      covers. Do NOT consult `aspect.triggers` (design D2) — comment why.
- [x] 4.2 Return a per-(module, host) result so callers can render it and decide fatality.
- [x] 4.3 Unit-test: a system in a covered zone gets the aspect; one in an uncovered zone
      does not; a denied aspect does not run; an `api_only` system is skipped; an aspect
      declaring only `on_install` still runs (D2's whole point).

## 5. Wire the deploy path (D3, D4)

- [x] 5.1 Call `reconcileAspectsForSystems` in `deployModuleImpl` between the `waitForSSH`
      block and `executeAnsible`, scoped to the systems `recordDeployedSystemForModule`
      just returned. Exclude the deploying module's own aspect — its `on_install` fan-out
      already covers it.
- [x] 5.2 On failure, fail the deploy naming the aspect's PROVIDING module, the host, and
      the Ansible error. Comment that this is deliberately opposite to the outbound
      direction's forward-progress semantics, and why.
- [ ] 5.3 Unit-test both: a passing reconcile lets the deploy continue; a failing one
      returns `success: false` with the provider named, and `executeAnsible` is never called.
- [~] 5.4 **Atomicity round trip (design D4b) — PARTIALLY covered, gap stated.**
      - Covered: IPAM reuse on re-deploy is already asserted by
        `src/ipam/auto-allocator.test.ts` ("reuses existing allocation for same
        module"), which is the leak/duplicate-guest risk celilo#892 is about.
      - Verified by reading, not by a test: `deployModuleImpl` has NO rollback path
        at all — no destroy, no allocation release, no `deleteDeployedSystem` — so
        rows, guest and allocation survive an inbound failure exactly as they
        survive the `executeAnsible` failure on the next line.
      - **NOT covered:** a regression test that would fail if someone later ADDED a
        rollback path. There is no unit or integration harness for `deployModule`
        anywhere in the repo (it is covered by e2e only), so this needs a deploy
        harness that does not exist. Building one is out of scope here and is worth
        its own issue rather than a bespoke seam added for one assertion.
        **Filed as celilo#913** (category:tech-debt, severity:medium), naming what
        would have to exist so the next person does not re-derive why it was skipped.
- [x] 5.5 Skip paused providers in the reconcile (D4a) — this is the documented escape
      hatch for a wedged aspect. Test it.

## 6. Wire the machine-pool path (D5)

- [x] 6.1 Call the same entry point from `handleMachineAdd` after `addMachine` succeeds.
- [x] 6.2 Failure is a warning naming the aspect and the converging command; the machine
      stays added. Unit-test that.

## 7. The coverage gate (D7)

- [x] 7.1 Add `--deep` to `system doctor` and wire `verifyAspectCoverage` into the fleet
      section behind it. Default passes stay cheap and never SSH.
- [x] 7.2 Render each missing (system, aspect) with the converging command; `--fix` re-runs
      the aspect for real, scoped to the hosts measured as missing.
- [x] 7.3 Render unknown hosts with the reason and do NOT converge them under `--fix` —
      celilo does not know what state they are in, so there is nothing to converge toward.
- [ ] 7.4 Unit-test applied / missing / unknown / paused-provider, and that the check does
      not run — at all — without `--deep`.
- [x] 7.5 Note in `reference/MODULE_DEVELOPMENT_GUIDE.md` that an aspect role built from
      check-capable modules (`copy`, `template`, `lineinfile`, `file`, `package`, `service`)
      is visible to `doctor --deep`, and one built from `command`/`shell` reports unknown
      forever unless its tasks carry an honest `check_mode:` / `changed_when:`.

## 8. Prove the fix

- [ ] 8.1 Re-run the suite from 1.1 with the fix in. Both orderings green.
- [ ] 8.2 Confirm `cele2e status` is free before any run; never force another session's lock.
- [ ] 8.3 Decide whether `cele2e build-infra` is needed (default: yes if uncertain) — this
      change touches `apps/celilo`, whose tarball install.sh fetches.

## 9. Specs, docs, gates

- [ ] 9.1 Merge the delta spec into `openspec/specs/base-module-aspects/spec.md`.
- [x] 9.2 Update `apps/celilo/CELILO_SUBSYSTEMS.md` — aspect convergence and coverage
      verification are new framework behaviours with new entry points.
- [ ] 9.3 A real changeset (`bunx changeset`, not `--empty`) — `apps/celilo` is
      `@celilo/cli`. A bug fix in shipped behaviour plus new surface: minor.
- [ ] 9.4 Repo-root gates green: `bunx biome check .`, `bun run check:typecheck`,
      `bun run check:modules`.
- [x] 9.5 In the PR, say that #900's e2e workaround (search that suite for `celilo#902`)
      can now be deleted — do NOT delete it here, that branch is in flight.
