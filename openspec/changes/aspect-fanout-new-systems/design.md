## Context

See proposal.md — Why. The constraints that shape the approach, all read out of the
current tree:

**The fan-out is a snapshot, and the snapshot is the whole bug.**
`planAspectFanOut(aspect, {excludeHostnames})` reads `getSystemsByZone` (machine pool)
plus `getContainerSystemsInZones` (container_service LXCs) and returns whatever exists
at that instant. It is correct for what it does. Nothing re-runs it.

**`maybeRunAspectForTrigger` is provider-scoped.** It takes one `moduleId` and that
module's manifest, checks approval, and fans that one aspect across the fleet. The
inbound direction — one system, every module's aspect — has no equivalent. Both
directions need the same approval gate and the same runner, so the fix is a second
entry point over the existing machinery, not a second machinery.

**The deploy already knows exactly which systems are new.**
`recordDeployedSystemForModule` (module-deploy.ts:936) returns `recorded[]` — the rows
just written for this module. That is the new-system set, available before the module's
own Ansible runs at line 1174, and after `waitForSSH` at line 1142 proves the host is
reachable.

**`system.created.<module>` is emitted, but far too late and for a different purpose.**
It fires at module-deploy.ts:1410, after Ansible, after hooks, at the end of a
successful deploy. `knot-unbound-internal` subscribes to it for DNS *registration*,
where after-the-fact is fine. For resolver configuration it is not: the module's own
playbook and `on_install` hook have already run against a host that cannot resolve
internal names.

**There is no record of what an aspect did to which host.** `aspect_approvals` records
operator consent per (module, version). Nothing records application. So today the
question "does this system have the aspects its zone entitles it to?" is unanswerable
from the database, which is why the defect was silent for as long as it was.

**No `celilo fleet` command surface exists** despite being specified. The converging
action available today is `celilo module deploy <provider>`, which re-fans-out.

## Goals / Non-Goals

**Goals:**
- A system created after a provider deployed receives that provider's applicable
  aspects, with no operator action and no redeploy of the provider.
- It receives them *before* its own module configures it.
- A system missing an aspect its zone entitles it to is detectable without SSH.
- Both orderings proven: provider-then-system and system-then-provider.

**Non-Goals:**
- The `celilo fleet` command surface (`fleet list` / `status` / `redeploy`). Still
  specified, still unbuilt; this change adds the data it would read but not the
  commands. Tracked separately.
- The other unfired triggers: `on_aspect_change`, `on_module_config_change`,
  `on_capability_data_change`.
- Retrying a failed aspect. D4 in the existing spec is forward-progress-only and stays.
- Fixing `dns-client-config`, `wireguard-manager`, or `caddy-internal`. All correct.

## Decisions

### D1. The reconcile runs inline in the deploy, not off a `system.created.*` bus subscription

**Decision: a direct call inside `deployModuleImpl`, not a bus subscriber.**

The bus route is the obvious symmetry — `knot-unbound-internal` already subscribes to
`system.created.*` for DNS registration, and mirroring that for aspects is the smaller
conceptual step. It is the wrong one here, for three reasons:

1. **Ordering.** `system.created` is emitted at the *end* of a successful deploy. A
   subscriber fires after the new module's playbook and `on_install` hook have already
   run. In the #902 case wireguard-manager's own deploy completes against a host with a
   public resolver; the aspect would land afterwards and the operator would see a
   deploy that succeeded and an app that could not reach its IdP. Moving the emit
   earlier is not an option — other subscribers depend on it meaning "deploy done".
2. **Failure visibility.** A subscriber's failure surfaces in the dispatcher's delivery
   log, not in the deploy the operator is watching.
3. **Liveness.** A bus subscriber requires the dispatcher to be running. Aspect
   application would then be silently conditional on a background daemon — the same
   class of silence this change exists to remove.

The inline call is synchronous, ordered, visible in the deploy output, unit-testable
without a bus, and works when the dispatcher is down.

**Cost accepted:** `deployModuleImpl` is already long and this adds to it. Mitigated by
keeping the logic entirely in `aspect-runner.ts` — the deploy call site is one `await`
and a log line, the same shape as the existing `maybeRunAspectForTrigger` call.

### D2. Zone coverage gates an inbound reconcile; the aspect's `triggers` list does not

**Decision: an approved aspect whose `applicable_zones` covers the new system's zone
runs on it, whether or not the manifest lists `on_new_system_in_zone`.**

The alternative — require the declaration, and bump `knot-unbound-internal` and
`technitium` to add it — is more explicit and is what the trigger enum's existence
suggests. It costs more than it looks:

- Adding a trigger changes `computeAspectScopeHash`, which invalidates every existing
  `aspect_approvals` row, which raises a **re-approval interview on the next deploy of
  each provider**. On the live fleet that is an operator interruption caused entirely by
  a bug fix.
- It makes correct fleet convergence opt-in per module, so the next module that forgets
  the declaration reintroduces #902 quietly. The failure mode of this change must not
  be the failure mode it fixes.
- The spec does not condition it. Its scenario reads "every approved aspect whose
  `applicable_zones` includes that zone SHALL run on the new system" — zone coverage,
  full stop.

So `applicable_zones` is the target set, exactly as the spec's *Modules declare
base-module aspects* requirement already says ("these zones ARE the target set").
`triggers` stays what it is today: which *provider-side* events cause a fleet-wide
fan-out. The trigger recorded for an inbound reconcile is `on_new_system_in_zone`, for
logging and for the application record, without being consulted as a gate.

**Consequence for consent:** approval is still required and still checked. An aspect
with no approval, or a denied one, does not run inbound either. The consent interview
raised at import time already describes the zones, which is the scope the operator
approved.

### D3. The reconcile happens after `waitForSSH` and before the module's own Ansible

**Decision: insert between module-deploy.ts:1142 (`waitForSSH`) and 1174
(`executeAnsible`).**

- After `waitForSSH`, so the host is proven reachable and the aspect's own Ansible does
  not fail UNREACHABLE on a still-booting LXC.
- After `recordDeployedSystemForModule` (line 936), so the new systems are rows and the
  zone is known.
- Before `executeAnsible`, so the module's playbook and its `on_install` hook run
  against a host with the fleet's resolver, apt sources, and whatever else aspects own.

The alternative — reconcile at the end, alongside the existing `on_install` fan-out —
is a smaller diff and leaves the deploy's shape untouched, but reproduces the ordering
half of #902: the module still configures itself on a misconfigured host. Rejected.

### D4. An inbound aspect failure fails the deploy that created the system

**Decision: yes, fail it — the opposite of the outbound direction's semantics, deliberately.**

The existing spec (*Partial fan-out failure converges forward*) says an aspect failure
does not roll back and does not fail the provider's deploy. That is right for the
outbound direction: the provider is up, the fleet is partially converged, and other
systems' state is not the provider's problem.

Inbound is not symmetric. The failing aspect is a *prerequisite of the system being
deployed right now*. Continuing means running the module's playbook against a host we
know is misconfigured, producing exactly the outcome of #902 with a green deploy on top
of it. The system's rows are already written, so a retry after the operator fixes the
cause is a plain `celilo module deploy <module>` — no cleanup, no rollback, consistent
with forward-progress.

The deploy fails with the aspect's provider named, the host named, and the Ansible
error, so the operator is not left guessing which of two modules broke.

**Note the asymmetry is visible in the code and must be commented as intentional**, or
the next reader will "fix" one direction to match the other.

### D5. `machine add` reconciles through the same entry point

A pool machine joining a zone is a new system by the same definition, and
`getSystemsByZone` already includes machines in fan-out targets, so today a machine
added after a provider deployed has the identical defect. `handleMachineAdd` calls
`reconcileAspectsForSystems` after `addMachine` succeeds.

**Failure semantics differ from D4:** the machine is already in the pool and no module
is being deployed onto it yet. A failure is reported as a warning naming the aspect and
the convergence command; the machine stays added. Nothing downstream is proceeding on a
false premise, which is what made D4 fatal.

### D6. A new `aspect_applications` table records what actually landed

**Decision: add the table.**

```
aspect_applications
  module_id    text     FK modules.id, cascade      -- the aspect's provider
  hostname     text                                  -- the target system
  role         text                                  -- aspect.ansible_role
  scope_hash   text                                  -- the approved scope it ran under
  trigger      text                                  -- on_install | on_new_system_in_zone
  applied_at   integer  timestamp
  success      integer  boolean
  error        text     nullable
  PRIMARY KEY (module_id, hostname)                  -- last application wins
```

This is the only new persistence in the change and it needs justifying, because a
deploy-time assertion would satisfy the letter of "a recurrence gate" without it: at
the end of a deploy that created systems, assert every applicable approved aspect ran,
and fail loudly otherwise. That is cheaper and it is a real gate.

It is not sufficient, for one reason: it can only ever fire on systems created *after
this change ships*. The installed base — every system already carrying the defect,
including the live fleet's `technitium` targets — is invisible to it. A gate that
cannot see the population the bug is currently in is not the gate this needs. Answering
"which systems are missing an aspect" without SSH requires a record of what landed, and
there is none.

Two things fall out for free: this is precisely the data the already-specified `fleet
status` ("per system, which aspects last applied, when, and the result") must read, and
a per-host row makes the doctor check exact rather than inferential.

**Rejected alternative:** deriving it from `module_systems.createdAt` vs the provider's
`lastDeployedAt`. Cheaper, no migration, and wrong — it infers application from
timestamps, so a fan-out that ran and *failed* reads as applied.

### D7. The recurrence gate is a `system doctor` check; "no record" reports as unknown, not as failure

A new check in `fleet-checks.ts`: for each installed module with an approved, consented
aspect, for each non-`api_only` system whose zone is in `applicable_zones`, assert a
successful `aspect_applications` row exists.

Three outcomes, deliberately distinct:

- **row, success** — pass.
- **row, failure** — fail, with the recorded error and the converging command.
- **no row** — **unknown**, reported with the same converging command but not counted a
  failure.

The `unknown` state exists because of the upgrade: the moment this ships, no fleet has
any application rows, so treating absence as failure would light up every system on
every fleet at once and teach operators to ignore the check. Backfilling the rows as
"applied" would be worse — it would assert something we have not verified, on exactly
the systems most likely to be wrong. Unknown is the honest state, it clears the first
time each provider converges, and it does not cry wolf.

### D8. Converging an existing fleet is `celilo module deploy <provider>`

No backfill migration, no new command. Redeploying a provider re-fans its aspect across
the whole fleet, fixing the affected systems and populating their application rows. The
doctor check names this command per finding.

Building `celilo fleet redeploy` for a nicer one-shot is real work with its own spec
surface and is out of scope here.

## Risks / Trade-offs

**A slow aspect now sits in the critical path of every deploy that creates a system.**
`dns-client-config` is one small play against one host. If an aspect were expensive this
would be felt. Accepted: correctness of the host precedes the module that runs on it,
and the reconcile is scoped to the new systems only — never the whole fleet.

**D4 makes an unrelated module's broken aspect able to fail your deploy.** That is the
point — the alternative is a deploy that succeeds onto a host it knows is wrong — but
the error message has to make the ownership obvious or it will read as a bug in the
module being deployed.

**The two directions now have opposite failure semantics** (D4). Commented at both call
sites and stated in the spec delta.

## Migration Plan

One additive Drizzle migration creating `aspect_applications`. No column changes, no
data migration, nothing to backfill (D7). `apt upgrade` does not run migrations on
celilo-mgr — the migration must be applied there explicitly as part of the rollout.

## Open Questions

None blocking. `celilo fleet` remains specified-and-unbuilt; this change makes its data
available and deliberately does not build it.

## Critical Files

| file | change |
|---|---|
| `apps/celilo/src/services/aspect-runner.ts` | `onlyHostnames` scoping on `planAspectFanOut`; new `reconcileAspectsForSystems()`; write application rows |
| `apps/celilo/src/services/module-deploy.ts` | reconcile call between `waitForSSH` and `executeAnsible` (D3, D4) |
| `apps/celilo/src/cli/commands/machine-add.ts` | reconcile call after `addMachine` (D5) |
| `apps/celilo/src/db/schema.ts` + `drizzle/` | `aspect_applications` (D6) |
| `apps/celilo/src/services/fleet-checks.ts` | the recurrence check (D7) |
| `apps/celilo/src/cli/commands/system-doctor.ts` | render it |
| `openspec/specs/base-module-aspects/spec.md` | convergence requirement, ordering, failure semantics |
| `e2e/tests/` | new suite, proxmox simulator, both orderings |
