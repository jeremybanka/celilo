> **Status (2026-08-01): the PULL half now works and is specified separately.**
> The registry poll → posture → deploy → verify path was proven unattended on the
> production fleet (tasks 3.2 and 3.3) and is now a shipped capability at
> [`openspec/specs/module-auto-upgrade/spec.md`](../../specs/module-auto-upgrade/spec.md).
> It had never actually run: the subscription's handler omitted `--poll`, so the
> dispatcher's positionally-appended event id was consumed as the optional module
> name and every tick failed — 3108 abandoned deliveries, 0 successes, with nothing
> reporting it. This change stays OPEN for the **build** half (task 3.1, the builder
> publishing a `.netapp` on merge) and for the unattended-publish staleness question
> (tasks 2.1b / 2.3), which is tracked as issue #548 — `--allow-stale` is currently
> passed unconditionally by `release.yml`, disabling both publish safeguards, against
> 21 of 21 modules with stale manifests.

## Why

The build bus makes a fix flow autonomously from a merged PR to the live fleet:
`PR merged → Forgejo CI (test → build → publish .netapp) → celilo-registry → celilo-mgr
polls → module upgrade (posture-gated) → verify`. Most of this pipeline is **already
shipped** to the live fleet (2026-06-23): the `celilo module upgrade` CD verb + posture
classifier (module upgrade verb + deploy-posture classifier, celilo#207), the registry-poll CD job wired to `timer.tick.15m` (celilo#208), and
CI publish auth via `source_forge.registerRepo` + the `registry_publish` scoped-token
capability (per-repo scoped CI publish tokens, celilo#209). lunacycle is deployed and its `register-forge` hook runs in prod.

This change scopes to the **unshipped remainder** that still blocks the fully hands-off
`merge → publish → poll → fleet` loop:

1. The **builder VM** (the Proxmox builder runner, celilo#198) that runs an app's release e2e/build job — a merge
   currently can't trigger unattended e2e because there is no standing builder.
2. A standing answer for the **app-CD stale-manifest gate** (celilo#232) so an app's
   `release.yml` publish runs unattended instead of stalling on the interactive
   stale-manifest prompt.

Everything else in the pipeline (poll, posture, upgrade verb, scoped tokens) is live and
not re-litigated here.

## What Changes

- A **dedicated builder VM** SHALL be provisioned and registered as a Forgejo runner so an
  app's release workflow can run e2e/build unattended on a merge, sized adequately for the
  suite (the under-RAM builder was the known gap).
- The **app-side publish step SHALL run unattended** past the stale-manifest gate: a
  release workflow that publishes a `.netapp` must not block on the interactive
  release-touch prompt. Staleness is either resolved deterministically in CI or the gate
  provides a non-interactive, auditable bypass scoped to CI.
- The fully hands-off loop SHALL be provable end-to-end: a merged app PR builds, publishes,
  and the celilo-mgr poll upgrades the live module with no operator keystroke.

## Capabilities

### New Capabilities

- `build-bus-release-loop`: the hands-off release tail — a standing builder that runs
  release e2e/build on merge, and an unattended publish that clears the stale-manifest gate.

### Modified Capabilities

<!-- none: the CD verb, poll, and scoped-token capabilities already shipped and are
     unchanged by this remainder. -->

## Impact

- Proxmox capacity / lifecycle: the builder VM (celilo#198) — provisioning, sizing, and
  runner registration.
- App CI reference workflows (`reference/forgejo-workflows/`, `APP_CI_REFERENCE.md`) — the
  release job wires the builder and the unattended publish.
- Publish preflight (the stale-manifest gate, celilo#232) — a CI-scoped non-interactive path.
- celilo-registry poll CD — no code change; it is the downstream consumer that proves the loop.
