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

**The trigger enum made the feature look present.** `on_new_system_in_zone` is a valid
manifest value (`manifest/schema.ts:806`), validated, covered by tests, and wired to
nothing. A manifest can declare it today and pass every gate. Nothing turns red when the
behaviour is absent, because what is missing is the *wiring*, and the wiring had no test.
That is the same shape as the `@celilo/terraform-fake` defect found on celilo#900 — a
function gated by tests whose call site was not — and it is why task 1 runs the e2e suite
against unmodified `main` first.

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
  specified, still unbuilt. `doctor --deep` answers the operator question that matters
  most (D7) without it.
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

#### D4a. Blast radius, and the escape hatch

Fatal means one broken or flaky aspect stops **every** new deploy on the fleet, including
deploys with nothing to do with it. Aspects carry no notion of criticality today, so this
is all-or-nothing, and it needs a named answer rather than an unexamined one.

The escape hatch already exists and costs nothing to adopt: **`celilo module pause
<provider>`**. `PAUSED` is a real `ModuleState` and `reconcileAspectsForSystems` skips
paused modules, exactly as the rest of the control plane does. An operator whose
non-essential aspect is wedging deploys pauses its provider, deploys, and unpauses. The
aspect's own module keeps running — pause quiesces the control plane, not the data plane.

This is deliberately **not** a per-aspect `required: false` field. Inventing a criticality
axis speculatively is what YAGNI is for, and it would have to be approved through the same
consent flow, which means shipping it changes every scope hash. If operators reach for
pause often enough that it becomes a ritual, that is the evidence for the field, and it
can be added then.

The doctor check (D7) reports a paused provider's entitled-but-unconverged systems, so
pausing to get unstuck cannot quietly become permanent.

#### D4b. What survives a failed inbound aspect

The important half of the fatality question is what state the world is left in, because
getting it wrong turns a fix for #902 into an IPAM-leak or duplicate-guest generator —
and this machinery has form (celilo#892, ingress IP reservations leaking on removal).

**The answer is precedent, not new machinery: the inbound reconcile fails in the same
place, and leaves the same state, as an `executeAnsible` failure already does today.**
Verified in the current tree:

- **`deployModuleImpl` has no rollback path at all** — no destroy, no allocation release,
  no `deleteDeployedSystem`. A failed Ansible run at line 1174 already returns
  `{success: false}` over a live guest with its rows written. D3 puts the reconcile
  immediately before that call, so it inherits the behaviour rather than inventing one.
- **The `module_systems` rows survive.** They were written at line 936 and nothing removes
  them.
- **The guest survives.** Terraform already applied and its state persists; nothing
  destroys it.
- **The IPAM allocation is held, not leaked.** It is keyed to the module, and
  `autoAllocate` (`ipam/auto-allocator.ts:222`) returns the existing allocation when one
  exists rather than taking a second. Held-for-the-module is the correct outcome: the
  system is real and still occupies that address.
- **`celilo module deploy <module>` is therefore re-runnable and converges on the same
  system** — same allocation, same terraform state, same rows, no second guest.

So the recovery story is "fix the cause, re-run the deploy", with no cleanup step. Task
5.4 tests exactly that round trip, because the property is load-bearing and currently
holds only by the absence of code.

### D5. `machine add` reconciles through the same entry point

A pool machine joining a zone is a new system by the same definition, and
`getSystemsByZone` already includes machines in fan-out targets, so today a machine
added after a provider deployed has the identical defect. `handleMachineAdd` calls
`reconcileAspectsForSystems` after `addMachine` succeeds.

**Failure semantics differ from D4:** the machine is already in the pool and no module
is being deployed onto it yet. A failure is reported as a warning naming the aspect and
the convergence command; the machine stays added. Nothing downstream is proceeding on a
false premise, which is what made D4 fatal.

### D6. No `aspect_applications` table — the entitled set is derived, and coverage is verified against the host

**Decision, revised after review: store nothing. Derive the "should have" set, and answer
"does have" by asking the system.**

The first draft of this decision added an `aspect_applications` table recording which
aspect last applied to which host. The objection that killed it is the right one: **a row
saying "aspect applied" is a claim about a remote host, and celilo has been burned
specifically by trusting a stored claim over live state.** celilo#626 is the case —
`dns_registrations` rows held a pinned `ip` and the refresher faithfully republished a
dead address over correct public DNS, with every in-fleet check green throughout. The rule
that came out of it is *verify the contract, not the verdict*, and an applications row is
a verdict. It can be true when written and false a minute later: a re-provision, an
operator edit, a package that rewrites the file. The table would be at its most confident
exactly where it is most likely to be wrong.

It is also unnecessary, because both halves of the question are answerable without it:

**"Should have" is already computed, by the code that does the fan-out.**
`planAspectFanOut(aspect)` returns precisely the set of systems an approved aspect applies
to — machine-pool boxes and container_service LXCs, `api_only` excluded. Running it per
approved aspect *is* the entitlement set, needs no new query, and cannot go stale, because
it is derived from the same rows that decide the fan-out. If the two ever disagreed, the
derived answer would be the correct one.

**"Does have" is answered by running the aspect in Ansible check mode.** `--check` against
the same materialized playbook reports whether the role would change anything. This is a
generic probe — it works for any aspect role without the framework knowing what the role
does — and it measures the host rather than a record of the host.
`materializeAspectAnsible` already produces everything it needs; `executeAnsible` gains a
`check?: boolean` that appends `--check`.

**Check mode has THREE outcomes, not two, and collapsing them reintroduces the bug this
decision exists to avoid.** A task that does not support check mode is not evaluated — it
is **skipped**, and reported as skipped rather than changed. So a role built from
`command:` / `shell:` tasks can complete a check run with zero changed tasks having never
been applied to that host at all. Read as a boolean, that is a confidently clean answer
about an unconverged host: the same failure shape as the stored row this decision removed,
arriving by a different route. `dns-client-config` is exact because
`ansible.builtin.copy` implements check properly; the hazard is the second aspect anyone
writes.

The per-host `PLAY RECAP` line carries what is needed, so the classification is one regex
over output celilo already receives:

| recap | outcome | |
|---|---|---|
| `changed=0`, `skipped=0` | **applied** | measured, converged |
| `changed>0` | **missing** | measured, not converged — `--fix` re-runs |
| `skipped>0` | **unknown** | *not measured* — the role has tasks check mode cannot evaluate |

`unknown` must say why, in those words, or it reads as a tool failure. It is reported and
never silently counted as applied.

**This is the same honesty the `unknown` state carried in the first draft**, kept for a
different and more durable reason. There it covered the cold start — every fleet having no
records on the day this ships — which time cures, and which putting the check behind a
flag (D7) retired. Here it covers roles check mode structurally cannot evaluate, which
time does not cure.

**Guidance for aspect authors** belongs with this: an aspect role built from check-capable
modules (`copy`, `template`, `lineinfile`, `file`, `package`, `service`) is visible to the
doctor; one built from `command`/`shell` is not, and reports unknown forever. Prefer the
former, and where a `command` is unavoidable, give it a `check_mode:` / `changed_when:`
that makes its evaluation honest. Today `dns-client-config` is the only aspect role in the
tree and it is check-clean.

**And when it reports a gap, the fix is to re-run the aspect.** Aspects are idempotent by
contract (the existing spec says so) and `dns-client-config` is idempotent by construction
— `ansible.builtin.copy` is a no-op when the content matches. Re-running is cheap and
self-healing where a table is neither.

**Cost accepted:** the probe SSHes to every entitled system, so it is not "read-only and
cheap" the way `fleet-checks.ts` intends its checks to be. That is why D7 puts it behind
its own flag rather than in the default doctor pass.

**Consequence for the specified `fleet status`** ("per system, which aspects last applied,
when, and the result"): with no table it can show entitlement and live coverage, but not
history. That is a better `fleet status` than one reporting a stale verdict, and if
history is genuinely wanted later it should be an append-only log of *runs* — which is an
honest record of what celilo did — not a per-host claim about current state.

### D7. The recurrence gate is `celilo system doctor --deep`, which measures rather than reports

Two different questions are being asked, and only the second needs the doctor:

1. **"Does a newly created system get its aspects?"** — gated at deploy time by D4, which
   is fatal. That gate is proven to fail before the fix lands (task 1.2). It needs no
   doctor check and no stored state.
2. **"Is the installed base missing aspects?"** — every system that predates this change,
   including the live fleet's `technitium` targets. This is what the doctor is for.

The check: for each installed, unpaused module with an approved and consented aspect, take
`planAspectFanOut`'s target set, run the aspect against it in check mode, and classify each
host applied / missing / unknown per D6. Missing hosts are reported with the converging
command; `--fix` re-runs the aspect for real on exactly those hosts. Unknown hosts are
reported with the reason — the role could not be evaluated — and are never converged
silently, because there is nothing to converge *toward*: celilo does not know whether they
are applied.

It lives behind a new `--deep` flag on `system doctor`, alongside the existing `--fleet`
and `--fix`. Default doctor runs stay cheap and silent; `--deep` reaches out over SSH and
answers for real.

Putting it behind a flag disposes of the **cold-start** cry-wolf problem the previous draft
needed `unknown` to manage: there is no "no record" case any more, because the check either
ran and measured or it did not run. `unknown` survives for the un-measurable-role case
instead (D6), which no amount of elapsed time fixes. The instinct behind it — *absence of a
record is not evidence of absence, and presence of one is not proof* — is what argued the
table away, and it applies just as hard to a clean check run.

### D8. Converging an existing fleet is `celilo module deploy <provider>`, or `doctor --deep --fix`

No backfill, no new command. Redeploying a provider re-fans its aspect across the whole
fleet, fixing the affected systems; `celilo system doctor --deep --fix` does the same
scoped to the hosts it measured as missing it. The doctor names both per finding.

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

**Ansible check mode can be wrong in both directions, and only one of them is safe.** A
role whose later task depends on an earlier one having really run can report a change when
applied — a false "missing", remedied by a harmless idempotent re-run. A role with
check-incapable tasks can report no change while never having been applied — a false
"applied", which is unsafe and is why `skipped>0` classifies as unknown rather than
applied (D6). The classification is what keeps the unsafe direction from existing; do not
simplify it to a boolean.

**A criticality axis is deliberately absent** (D4a). If pausing a provider to get past a
wedged aspect becomes routine, that is the evidence for a per-aspect `required:` field.

## Migration Plan

**None.** No schema change, no migration, nothing to backfill (D6). An existing fleet
converges by redeploying each aspect provider, or by `celilo system doctor --deep --fix`
once this ships (D8).

## Open Questions

None blocking. `celilo fleet` remains specified-and-unbuilt, and D6 changes what it would
be able to show — entitlement and live coverage rather than per-host history. Noted there.

## Critical Files

| file | change |
|---|---|
| `apps/celilo/src/services/aspect-runner.ts` | `onlyHostnames` scoping on `planAspectFanOut`; new `reconcileAspectsForSystems()`; skip paused providers |
| `apps/celilo/src/services/module-deploy.ts` | reconcile call between `waitForSSH` and `executeAnsible` (D3, D4) |
| `apps/celilo/src/cli/commands/machine-add.ts` | reconcile call after `addMachine` (D5) |
| `apps/celilo/src/services/deploy-ansible.ts` | `check?: boolean` → `--check`; per-host `PLAY RECAP` parse (D6) |
| `apps/celilo/src/services/fleet-checks.ts` | the coverage probe (D7) |
| `apps/celilo/src/cli/commands/system-doctor.ts` | `--deep` flag; render it |
| `openspec/specs/base-module-aspects/spec.md` | convergence requirement, ordering, failure semantics |
| `e2e/tests/` | new suite, proxmox simulator, both orderings |
