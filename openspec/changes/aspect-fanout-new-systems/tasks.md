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

## 2. Record what aspects actually did

- [ ] 2.1 Add the `aspect_applications` table to `db/schema.ts` per design D6; generate the
      Drizzle migration. Additive only, no backfill.
- [ ] 2.2 `recordAspectApplication()` / `findAspectApplication()` / `listAspectApplications()`
      in a service alongside `aspect-approvals.ts`. Drizzle operator functions only —
      `eq(...)`, never `col === val`.
- [ ] 2.3 Write a row per target from `runAspectFanOut`, for BOTH directions, success and
      failure. Unit-test that a failed fan-out leaves a `success: false` row with the error.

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

## 6. Wire the machine-pool path (D5)

- [ ] 6.1 Call the same entry point from `handleMachineAdd` after `addMachine` succeeds.
- [ ] 6.2 Failure is a warning naming the aspect and the converging command; the machine
      stays added. Unit-test that.

## 7. The recurrence gate (D7)

- [ ] 7.1 Add the check to `fleet-checks.ts`: for each approved+consented aspect, for each
      non-`api_only` system in its `applicable_zones`, classify pass / fail / unknown per D7.
- [ ] 7.2 Render it in `system doctor`, naming `celilo module deploy <provider>` per finding.
- [ ] 7.3 Unit-test all three outcomes, including that a fleet with zero application rows
      reports unknown and not failure.

## 8. Prove the fix

- [ ] 8.1 Re-run the suite from 1.1 with the fix in. Both orderings green.
- [ ] 8.2 Confirm `cele2e status` is free before any run; never force another session's lock.
- [ ] 8.3 Decide whether `cele2e build-infra` is needed (default: yes if uncertain) — this
      change touches `apps/celilo`, whose tarball install.sh fetches.

## 9. Specs, docs, gates

- [ ] 9.1 Merge the delta spec into `openspec/specs/base-module-aspects/spec.md`.
- [ ] 9.2 Update `apps/celilo/CELILO_SUBSYSTEMS.md` — aspect convergence is a new
      framework behaviour with a new entry point.
- [ ] 9.3 A real changeset (`bunx changeset`, not `--empty`) — `apps/celilo` is
      `@celilo/cli`. A bug fix in shipped behaviour plus new surface: minor.
- [ ] 9.4 Repo-root gates green: `bunx biome check .`, `bun run check:typecheck`,
      `bun run check:modules`.
- [ ] 9.5 In the PR, say that #900's e2e workaround (search that suite for `celilo#902`)
      can now be deleted — do NOT delete it here, that branch is in flight.
