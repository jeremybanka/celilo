## Status

**~67% done (4/6 implementation tasks; section 3 is live-fleet verification).**
Archive candidate: **NO** (2.1 partial, 2.3 not-done, and the whole loop's live
proof — section 3 — is unverifiable here).
Evidence:
- Builder VM + runner implemented as a module: `modules/forgejo-builder/manifest.yml:18` (`requires.system.type: vm`, cpu 4 / memory 8192 / disk 80) + multi-label runner `docker,celilo-builder:host` at `modules/forgejo-builder/manifest.yml:97`.
- App release workflow reference exists and wires the builder: `reference/forgejo-workflows/release.yml:29` (`runs-on: celilo-builder`) → publish via `celilo module publish` at `:80`.
- App-CD publish path is already non-interactive (no prompt to block on): `apps/celilo/src/cli/commands/module-publish.ts:176`.

**Capabilities touched:** `build-bus-release-loop`

## 1. Builder VM for release e2e (the Proxmox builder runner, celilo#198)

- [x] 1.1 Provision a dedicated builder VM sized for the release e2e/build suite (address the under-RAM gap) — done: implemented as the `forgejo-builder` module, a real-kernel VM (`requires.system.type: vm`) sized cpu 4 / memory 8192 / disk 80 — `modules/forgejo-builder/manifest.yml:18-26`. (Live deployment to prod is the section-3 verify step; the reference `release.yml:16-19` notes the runner still needs deploying to activate the loop.)
- [x] 1.2 Register the builder VM as a Forgejo runner reachable by app release workflows — done: the module registers a multi-label act_runner (`docker` for hermetic jobs, `celilo-builder:host` for cele2e) via `source_forge`-provided token — `modules/forgejo-builder/manifest.yml:86-97`, `modules/forgejo-builder/scripts/setup.ts`.
- [x] 1.3 Wire an app's release workflow (lunacycle first) to run its e2e/build job on the builder on merge — done: reference workflow `reference/forgejo-workflows/release.yml` — `e2e` job `runs-on: celilo-builder` (:29), `publish` `needs: [e2e]` (:49). (Actual adoption in the external lunacycle repo is operational — not verifiable in this repo.)

## 2. Unattended publish past the stale-manifest gate (celilo#232)

- [ ] 2.1a <partial: mechanism exists> The app-CD publish path uses `celilo module publish`, which is structurally non-interactive and additionally SKIPS the stale gate for `changeset`/`pin` version sources — `apps/celilo/src/cli/commands/module-publish.ts:174-176` (`staleGateApplies = versionKind !== 'changeset' && versionKind !== 'pin'`). An app on changeset versioning never hits the gate.
- [ ] 2.1b <remaining: no documented standing answer wired> The reference `release.yml` neither passes `--allow-stale` nor documents a deterministic staleness-resolution decision (`reference/forgejo-workflows/release.yml:77-80`). No single "standing answer" is committed.
- [x] 2.2 Implement so `release.yml`'s publish never blocks on the interactive prompt — DONE (superseded): the app-CD path invokes `celilo module publish`, which on stale-drift RETURNS a failure result rather than prompting (`apps/celilo/src/cli/commands/module-publish.ts:176-193`); it never calls `promptText`. The interactive release-touch prompt lives only in the monorepo `bun run publish` driver, which app CD does not use.
- [ ] 2.3 Ensure the bypass (if used) is auditable and scoped to CI, never the operator's local publish path — not done: the only bypass is the global `--allow-stale` flag (`module-publish.ts:379`), available everywhere and guarded only by a CLAUDE.md warning; there is no CI-scoped, auditable bypass mechanism.

## 3. Prove the hands-off loop end-to-end

- [ ] 3.1 Merge an app PR; confirm CI builds, runs e2e on the builder, and publishes a new `.netapp` unattended — (manual/runtime — not verified here; requires the deployed builder runner)
- [x] 3.2 Confirm celilo-mgr's registry poll picks up the new version and `module upgrade` runs with the derived posture — **VERIFIED on the production fleet 2026-08-01.** Root cause of the poll never running was found and fixed first: the handler was a bare `celilo module upgrade`, and the dispatcher appends the event id positionally, so every tick died with `Module not found: <event_id>` (3108 abandoned deliveries, 0 successes). Fixed to `celilo module upgrade --poll` (celilo-mgmt 0.2.2). Evidence: tick `5983` (`timer.tick.15m`, `emittedBy: "dispatcher-timer"`) → `deploy.completed.celilo-website` event `5986`, `durationMs 17771`, deploy starting 15.2s after the tick. Posture was `safe`, forced by `upgrade_policy=always-safe` over a revision delta that derives `fast` on its own — confirmed by running `resolveDeployPosture` against the exact production values (`{"posture":"safe","reason":"module upgrade_policy=always-safe"}` vs `fast` by default). Settable at all only because of #516 (`FRAMEWORK_CONFIG_KEYS`); before that `upgrade_policy` was declared by no module and therefore unreachable fleet-wide.
- [x] 3.3 Verify the live module serves the new version with no operator keystroke in the loop — **VERIFIED**: `celilo-website` went `1.0.1+2` → `1.0.1+3` and reached state `VERIFIED`, i.e. its post-deploy health check passed against the new version. No operator interaction: the tick is machine-emitted and the deploy followed automatically. Caveat recorded rather than glossed — no pre-deploy backup was taken, correctly: `celilo-website` declares no `on_backup` hook, so `needsPreUpgradeBackup` returned false and the explicit warn-and-proceed branch fired. `always-safe` guarantees safe posture, NOT a backup. Harmless for a static site; NOT harmless for a data-bearing module, and called out in `openspec/specs/module-auto-upgrade/spec.md`.
