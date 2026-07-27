## Why

The build bus makes a fix flow autonomously from a merged PR to the live fleet:
`PR merged → Forgejo CI (test → build → publish .netapp) → celilo-registry → celilo-mgr
polls → module upgrade (posture-gated) → verify`. Most of this pipeline is **already
shipped** to the live fleet (2026-06-23): the `celilo module upgrade` CD verb + posture
classifier (ISS-0138), the registry-poll CD job wired to `timer.tick.15m` (ISS-0139), and
CI publish auth via `source_forge.registerRepo` + the `registry_publish` scoped-token
capability (ISS-0140). lunacycle is deployed and its `register-forge` hook runs in prod.

This change scopes to the **unshipped remainder** that still blocks the fully hands-off
`merge → publish → poll → fleet` loop:

1. The **builder VM** (ISS-0129) that runs an app's release e2e/build job — a merge
   currently can't trigger unattended e2e because there is no standing builder.
2. A standing answer for the **app-CD stale-manifest gate** (ISS-0149) so an app's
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

- Proxmox capacity / lifecycle: the builder VM (ISS-0129) — provisioning, sizing, and
  runner registration.
- App CI reference workflows (`reference/forgejo-workflows/`, `APP_CI_REFERENCE.md`) — the
  release job wires the builder and the unattended publish.
- Publish preflight (the stale-manifest gate, ISS-0149) — a CI-scoped non-interactive path.
- celilo-registry poll CD — no code change; it is the downstream consumer that proves the loop.
