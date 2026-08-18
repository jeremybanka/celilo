## 1. Prove the defect first (Rule 7.6)

- [ ] 1.1 Write the e2e suite BEFORE the fix, provisioning through the proxmox simulator
      (repo policy celilo#891 — model on `e2e/tests/container-service-deploy.test.ts`;
      `machine add` cannot express "created after the provider deployed" the same way).
      Stage it: deploy the aspect provider, then deploy a module that provisions a system
      afterwards, then assert that system's `/etc/resolv.conf` names the fleet resolver.
- [ ] 1.2 Run it against unmodified `main` and **watch the new-system direction fail**.
      Record the output verbatim for the PR body. A gate nobody has seen fail is not a gate.
- [ ] 1.3 Add the reverse ordering to the same suite: system first, provider second — the
      `on_install` path, which must stay green throughout.

## 2. Verify coverage against the host, store nothing (design D6)

- [ ] 2.1 Add `check?: boolean` to `executeAnsible`'s options, appending `--check`. One
      argument; do not build a second execution path.
- [ ] 2.2 Parse the per-host `PLAY RECAP` line (`<host> : ok=N changed=N ... skipped=N`)
      into `{ host, changed, skipped, failed, unreachable }`. One regex over output celilo
      already receives. Unit-test it against real recap text including a host with
      `skipped>0`.
- [ ] 2.3 `verifyAspectCoverage({ db })` in `aspect-runner.ts`: for each installed,
      **unpaused** module with an approved+consented aspect, take `planAspectFanOut`'s
      target set and run the aspect in check mode, classifying each host per design D6 —
      `changed=0,skipped=0` applied / `changed>0` missing / `skipped>0` **unknown**. No new
      table, no migration — the entitled set is derived from the rows that already decide
      the fan-out.
- [ ] 2.4 **`skipped>0` must never classify as applied.** Unit-test that specifically: a
      recap with zero changes and non-zero skips returns unknown with the stated reason
      ("the role has tasks check mode cannot evaluate"), not applied. This is the unsafe
      direction — a confidently clean answer about an unconverged host — and it is the
      whole reason the classification is not a boolean.
- [ ] 2.5 Unit-test that the entitled set equals `planAspectFanOut`'s plan (same zone
      filter, same `api_only` skip) and that a paused provider is excluded from
      application but still reported as entitled.

## 3. Scope a fan-out to specific systems

- [ ] 3.1 Add `onlyHostnames?: string[]` to `planAspectFanOut`'s options, applied to both
      the machine-pool and container_service target sets. Unit-test that it intersects with
      `excludeHostnames` and never widens the plan.
- [ ] 3.2 Thread it through `runAspectFanOut` / `AspectRunOptions`.

## 4. The inbound entry point

- [ ] 4.1 `reconcileAspectsForSystems({ systems, db, trigger })` in `aspect-runner.ts`:
      for each installed module with a `base_module_aspect`, check approval exactly as
      `maybeRunAspectForTrigger` does (approved → run; denied → skip; no approval /
      scope changed → interview), then run it scoped to the systems whose zone the aspect
      covers. Do NOT consult `aspect.triggers` (design D2) — comment why.
- [ ] 4.2 Return a per-(module, host) result so callers can render it and decide fatality.
- [ ] 4.3 Unit-test: a system in a covered zone gets the aspect; one in an uncovered zone
      does not; a denied aspect does not run; an `api_only` system is skipped; an aspect
      declaring only `on_install` still runs (D2's whole point).

## 5. Wire the deploy path (D3, D4)

- [ ] 5.1 Call `reconcileAspectsForSystems` in `deployModuleImpl` between the `waitForSSH`
      block and `executeAnsible`, scoped to the systems `recordDeployedSystemForModule`
      just returned. Exclude the deploying module's own aspect — its `on_install` fan-out
      already covers it.
- [ ] 5.2 On failure, fail the deploy naming the aspect's PROVIDING module, the host, and
      the Ansible error. Comment that this is deliberately opposite to the outbound
      direction's forward-progress semantics, and why.
- [ ] 5.3 Unit-test both: a passing reconcile lets the deploy continue; a failing one
      returns `success: false` with the provider named, and `executeAnsible` is never called.
- [ ] 5.4 **Atomicity round trip (design D4b).** Test that after an inbound aspect failure
      the `module_systems` rows survive, the IPAM allocation is held rather than released or
      duplicated, and re-running the same deploy converges on the SAME system — same
      allocation, no second guest. The property currently holds only by the absence of a
      rollback path, so it needs a test that would notice one being added.
- [ ] 5.5 Skip paused providers in the reconcile (D4a) — this is the documented escape
      hatch for a wedged aspect. Test it.

## 6. Wire the machine-pool path (D5)

- [ ] 6.1 Call the same entry point from `handleMachineAdd` after `addMachine` succeeds.
- [ ] 6.2 Failure is a warning naming the aspect and the converging command; the machine
      stays added. Unit-test that.

## 7. The coverage gate (D7)

- [ ] 7.1 Add `--deep` to `system doctor` and wire `verifyAspectCoverage` into the fleet
      section behind it. Default passes stay cheap and never SSH.
- [ ] 7.2 Render each missing (system, aspect) with the converging command; `--fix` re-runs
      the aspect for real, scoped to the hosts measured as missing.
- [ ] 7.3 Render unknown hosts with the reason and do NOT converge them under `--fix` —
      celilo does not know what state they are in, so there is nothing to converge toward.
- [ ] 7.4 Unit-test applied / missing / unknown / paused-provider, and that the check does
      not run — at all — without `--deep`.
- [ ] 7.5 Note in `reference/MODULE_DEVELOPMENT_GUIDE.md` that an aspect role built from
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
- [ ] 9.2 Update `apps/celilo/CELILO_SUBSYSTEMS.md` — aspect convergence and coverage
      verification are new framework behaviours with new entry points.
- [ ] 9.3 A real changeset (`bunx changeset`, not `--empty`) — `apps/celilo` is
      `@celilo/cli`. A bug fix in shipped behaviour plus new surface: minor.
- [ ] 9.4 Repo-root gates green: `bunx biome check .`, `bun run check:typecheck`,
      `bun run check:modules`.
- [ ] 9.5 In the PR, say that #900's e2e workaround (search that suite for `celilo#902`)
      can now be deleted — do NOT delete it here, that branch is in flight.
