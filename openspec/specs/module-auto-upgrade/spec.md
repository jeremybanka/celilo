# Module Auto-Upgrade (Registry-Poll CD)

## Purpose

celilo-mgr pulls new module versions from the celilo registry and deploys them
unattended. A timer-driven event-bus subscription wakes a poll on a fixed
interval; the poll compares every installed module against the registry, and for
modules the operator has opted in, upgrades them under a derived deploy posture.

This is the **pull** half of continuous deployment. The **build** half — an
app's own CI building and publishing a new `.netapp` on merge — is specified
separately in `openspec/changes/build-bus-poll-cd` and is not yet shipped. The
two compose into the hands-off merge-to-fleet loop described there; this
capability is what makes the fleet side of it real.

Distinguish this from **`celilo apt-upgrade`**, which upgrades the celilo CLI
*itself* from the apt repo (see `CELILO_SUBSYSTEMS.md`). That is celilo
upgrading its own binary; this is celilo upgrading the *modules* it manages.
They are different subsystems with different triggers, and conflating them has
already caused confusion.

## Requirements

### Requirement: Timer-driven registry poll

celilo-mgmt SHALL declare an event-bus subscription that runs the registry poll
on a fixed interval. The subscription pattern SHALL be a `timer.tick.*` event
emitted by the dispatcher's timer, so the poll depends on no external scheduler
and no inbound network path.

The handler SHALL be `celilo module upgrade --poll`.

The `--poll` flag is **load-bearing and not decoration**. The dispatcher spawns
a subprocess handler as `<handler> <event_id>` (see
`openspec/specs/event-bus/spec.md`). `celilo module upgrade` takes an OPTIONAL
module-name argument, so a bare handler arrives as
`celilo module upgrade 5517` — the event id lands in the module-name slot and
every invocation fails with `Module not found: <event_id>`. This is a silent
failure class: the subscription is declared, appears in
`celilo events list-subscribers`, and never performs work. It ran that way for
3108 consecutive deliveries with zero successes.

Any subscription whose handler takes an optional positional argument SHALL pass
an explicit flag rather than relying on argument position.

#### Scenario: Poll runs on the timer with no external trigger

- **WHEN** the dispatcher emits a `timer.tick.15m` event
- **THEN** the registry-poll subscriber SHALL execute
  `celilo module upgrade --poll <event_id>`
- **AND** the trailing event id SHALL NOT be interpreted as a module name

#### Scenario: Poll with nothing to do succeeds quietly

- **WHEN** the poll runs and no opted-in module has a newer registry version
- **THEN** the delivery SHALL succeed
- **AND** no module SHALL be modified

Note for anyone reading delivery history as evidence: a `succeeded` delivery
does NOT demonstrate that an upgrade occurred. The no-work path also succeeds.
Proving CD works requires a version change, not a green delivery.

### Requirement: Auto-upgrade is per-module operator opt-in and fails closed

Whether a module is eligible for unattended upgrade SHALL be operator
configuration (`auto_upgrade`), not a property the module declares about itself.
A module author SHALL NOT be able to opt their own module into being upgraded
unattended on someone else's fleet.

`auto_upgrade` SHALL default to **false** when unset, absent, or unrecognized.
A module that has never been configured SHALL NOT be auto-upgraded.

#### Scenario: Unconfigured module is skipped

- **WHEN** the poll evaluates a module with no `auto_upgrade` config value
- **THEN** the module SHALL NOT be selected as an upgrade target

#### Scenario: Opted-in module with a newer version is selected

- **WHEN** a module has `auto_upgrade = true` and the registry holds a version
  the installed one is behind
- **THEN** the module SHALL be selected as an upgrade target

### Requirement: Framework config keys are settable on every module

`auto_upgrade` and `upgrade_policy` describe how celilo TREATS a module, not how
the module configures itself. They SHALL be accepted on any installed module
regardless of whether its manifest declares them.

Gating them on the manifest's `variables.owns` had this backwards: it required
each module author to opt into being manageable. Because no module declared
`upgrade_policy`, the key was unsettable fleet-wide, and `always-safe` — the only
control over unattended-upgrade risk — was permanently unreachable.

Values SHALL be validated at SET time and an unrecognized value SHALL be
REJECTED, not coerced. Both readers fail OPEN on an unrecognized value
(`upgrade_policy` falls back to `by-semver`, which on a patch means fast posture
and no backup), so a silently-coerced typo would leave the operator believing a
safety floor was armed when it was not.

#### Scenario: Policy set on a module that does not declare it

- **WHEN** an operator sets `upgrade_policy` on a module whose manifest does not
  declare the key
- **THEN** the value SHALL be accepted and persisted

#### Scenario: Mistyped policy is rejected

- **WHEN** an operator sets `upgrade_policy` to a value outside the permitted set
- **THEN** the command SHALL fail and name the permitted values
- **AND** the stored configuration SHALL be unchanged

### Requirement: Deploy posture is derived from the version delta, with an operator floor

Each upgrade SHALL run under a derived **posture**:

- **fast** — patch or revision delta; skips the pre-deploy backup.
- **safe** — minor or major delta; takes a pre-deploy backup first.

`upgrade_policy` SHALL override the derivation:

- `by-semver` (default) — posture follows the delta.
- `always-safe` — safe posture regardless of delta. A hard floor.
- `always-fast` — fast posture regardless of delta.

A registry **revision** bump (`+N`) SHALL be treated as a patch for
change-detection and posture purposes, so a republished module with an unchanged
semver is still detected and upgraded.

#### Scenario: always-safe raises a patch to safe

- **WHEN** a module with `upgrade_policy = always-safe` has a patch-or-revision
  delta available
- **THEN** the posture SHALL be `safe`, not the `fast` the delta alone implies

### Requirement: The pre-deploy backup is gated on the target manifest's on_backup hook

A `safe` posture SHALL take a pre-deploy backup **only if the TARGET version's
manifest declares an `on_backup` hook**. The gate SHALL consult the version being
upgraded TO, not the installed one, so a module that first ships backup support
protects its own next upgrade.

When the posture is `safe` and the target manifest declares no `on_backup` hook,
the upgrade SHALL proceed and SHALL emit a warning naming the absence.

**This is the sharp edge of this capability and SHALL be stated wherever
`always-safe` is documented.** `always-safe` does not guarantee a backup. It
guarantees safe *posture*; whether that produces a backup depends on the module
declaring the hook. For a module with no persistent data this is correct and
harmless. For a data-bearing module it means unattended upgrades can run with no
backup while the configuration reads `always-safe` and appears protective.

Operators SHALL confirm a data-bearing module declares `on_backup` before
enabling `auto_upgrade` on it.

#### Scenario: Safe posture, module declares on_backup

- **WHEN** an upgrade runs under `safe` posture and the target manifest declares
  an `on_backup` hook
- **THEN** a backup SHALL be created before deploying
- **AND** a failed backup SHALL abort the upgrade

#### Scenario: Safe posture, module declares no on_backup

- **WHEN** an upgrade runs under `safe` posture and the target manifest declares
  no `on_backup` hook
- **THEN** the upgrade SHALL proceed without a backup
- **AND** a warning naming the missing hook SHALL be emitted

### Requirement: Upgrade sequence and failure reporting

An upgrade SHALL proceed: resolve posture → fetch and update to the target
version → back up (if gated in) → deploy → verify via the module's health check.

A post-deploy health check reporting unhealthy or error SHALL be reported as a
FAILED upgrade, naming the version the module now sits at. The poll SHALL
continue to the remaining targets and SHALL report the aggregate as a failure
when any module failed.

#### Scenario: Post-deploy verification fails

- **WHEN** a module deploys but its health check reports unhealthy
- **THEN** the upgrade SHALL be reported as failed
- **AND** the reported error SHALL name the version now installed

## Verification

Demonstrated on the production fleet on 2026-08-01, unattended end to end:

```
tick 5983    timer.tick.15m    emittedBy: "dispatcher-timer"
deploy started                                        +15.2s
event 5986   deploy.completed.celilo-website          durationMs 17771
celilo-website   1.0.1+2  →  1.0.1+3                  State: VERIFIED
```

The tick was machine-emitted by the dispatcher and the deploy began 15 seconds
later with no operator keystroke. Posture was `safe`, forced by
`upgrade_policy = always-safe` against a revision delta that would otherwise have
derived `fast`. No backup was taken, correctly: `celilo-website` declares no
`on_backup` hook, and the warning branch fired as specified above.
