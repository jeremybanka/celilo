# Base-module aspects: per-zone fleet configuration via module composition

## Status

**Draft v4.** 2026-05-25. Architecture settled through three review
passes. The key shape: **any module can declare a "base-module
aspect"** — a small bundle of fleet-configuration code that gets
applied to OTHER systems based on which zones the manifest
declares. There is no opt-in step at deploy time; instead the
operator approves the aspect once at `celilo module import` time
(security-conscious consent). There is no standalone "celilo-base"
module — baseline concerns live in the module that owns the
underlying service (DNS in `knot-unbound-internal`, NTP in
`chrony`, logging in the LGTM-stack module, etc.).

## Context

### The triggering bug

Forgejo's `admin auth add-oauth` validates the OIDC issuer URL at
registration time by fetching `https://auth.<domain>/.well-known
/openid-configuration`. From inside the forgejo LXC the resolver
config writes the public IP for `auth.<domain>` (because nothing
told it to use the internal split-horizon resolver), and the
fetch fails.

The simulator is a faithful mirror of production here — real
home-lab deployments don't rely on hairpin NAT either; the
operator runs internal split-horizon DNS. The gap is in DNS
routing config, not in the network layer. Today, nobody owns the
"configure systems in this zone to use the internal DNS server"
responsibility.

### Capabilities the system already has

- `dns_internal` capability (provided by `knot-unbound-internal`
  and `technitium`) — exposes split-horizon DNS records.
- Caddy already auto-registers internal A records for every
  hostname it serves (caddy/scripts/setup-network.ts:222) when
  `dns_internal` is available — pointing at its internal NAT IP.
  So the data is there; what's missing is the config that tells
  systems in dmz/app/secure zones to *use* the internal resolver.

### Terminology

This doc uses **system** to mean "any thing that hosts a module
deployment" — covers both celilo machines (operator-provisioned
VPS / Pi / bare-metal, added via `machine add`) and LXCs/VMs
provisioned via container services (Proxmox, DigitalOcean). The
word "machine" has a specific narrower meaning in celilo (an
entry in the machine pool) and we avoid it where the broader
term applies. A companion note in `CLAUDE.md` makes this
distinction durable for future contributors.

### What we rejected before landing here

**A CLI flag like `machine add <ip> --dns-server <ip>`**: doesn't
compose (DNS isn't the only zone-baseline concern), can't be
upgraded after the fact, leaks the network topology into the
operator's mental model.

**Framework auto-injection of baseline config on every deploy**:
- Not every system should get it. Appliance / API-only systems
  (greenwave = the ISP modem with a locked-down API surface)
  can't run arbitrary code.
- Operators lose visibility — "what's actually configured on
  this system?" should be answerable by `celilo module list`,
  not by reading framework source.
- No upgrade path — baseline implementations change over time,
  and operators should see those upgrades the same way they see
  any other module upgrade.
- Operators rightly perceive hidden-code-on-my-systems as a
  security concern.

**A standalone monolithic `celilo-base` module**: forces all
baseline concerns (DNS, NTP, package mirror, logging, sysctls)
into one module. Doesn't compose, can't be upgraded piecewise,
awkward when operators want to swap one piece. And it doesn't
model reality — the natural owner of DNS config is the DNS-server
module, not a separate "base" module.

## Vision

A module has, in addition to its primary deployment, an optional
**base-module aspect**: a small bundle of Ansible code that
configures OTHER systems in specified zones to use the module's
service. The aspect:

- Is declared in the module's manifest (Ansible role, target
  zones, trigger events).
- Runs automatically when triggered — no per-deploy opt-in.
- Is **approved once at module-import time** (D2). The operator
  consents to the aspect's scope when importing the module;
  thereafter it runs without further prompts.

The motivating example:

```
modules/knot-unbound-internal/
├── manifest.yml           # declares the base-module aspect (see D1)
├── ansible/
│   ├── playbook.yml.tpl   # PRIMARY deployment (the knot server itself)
│   └── roles/
│       └── knot-unbound/  # PRIMARY role
└── base-module-aspect/    # auto-applied fleet config
    └── ansible/
        └── roles/
            └── dns-client-config/
                └── tasks/main.yml  # writes resolv.conf
```

Other modules that fit this pattern naturally:

- A `chrony` module's base-module aspect: write `/etc/chrony.conf`
  on systems in target zones to point at the chrony server.
- A `loki-promtail` (LGTM-stack) module's base-module aspect: install
  promtail and point it at the Loki endpoint, so every system in
  target zones ships logs to the central LGTM stack.
- A future `apt-cache-ng` module's base-module aspect: write
  `/etc/apt/apt.conf.d/01proxy` to route apt through the cache.

What is **not** changed by this design:
- Primary module deployment unchanged.
- Capability system unchanged.
- The dependency graph between modules is unaffected (a module's
  base-module aspect does NOT create a hidden dependency on it
  from other modules).

## Design Decisions

### D1. Modules declare base-module aspects in their manifest

A module's manifest gains an optional `base_module_aspect` block:

```yaml
# modules/knot-unbound-internal/manifest.yml
id: knot-unbound-internal
# ... existing fields ...

base_module_aspect:
  # The Ansible role under base-module-aspect/ansible/roles/ that
  # runs on every system in `applicable_zones`. Receives module
  # config + capability data as ansible vars plus a `target_zone`
  # fact (D3).
  ansible_role: dns-client-config

  # Zones this aspect fans out to. There is no operator-level
  # opt-in beyond the import-time approval (D2) — these zones ARE
  # the target set.
  applicable_zones: [dmz, app, secure, internal]

  # When should celilo trigger fan-out? See D4.
  triggers: [on_install, on_new_system_in_zone, on_module_config_change]
```

Modules that don't declare a `base_module_aspect` block work
exactly as today.

#### The management system is part of the fleet

When aspects fan out, **the celilo-mgmt system is in the target
set just like any other system**. The management box lives in the
`secure` zone (per `modules/celilo-mgmt/manifest.yml`), so any
aspect whose `applicable_zones` includes `secure` applies there
too. The DNS resolver, NTP server, package mirror, monitoring
agent, etc. that operator-chosen modules contribute should land
on the management box the same way they land on every other
non-`api_only` system.

This means: when SC3's aspect runner walks systems, the management
system must be discoverable as a system in its zone. The mechanism
is up to SC3, but the design constraint is that there's no
"management is special" branch in the aspect runner. From the
runner's perspective, mgmt is just another system in `secure`.

### D2. Import-time approval (consent, not opt-in)

There is no per-deploy opt-in or per-zone selection mechanism.
Instead, the operator approves the aspect ONCE, at module-import
time:

```
$ celilo module import knot-unbound-internal

Module 'knot-unbound-internal' declares a base-module aspect:
  Ansible role: dns-client-config
  Target zones: dmz, app, secure, internal
  Triggers: on_install, on_new_system_in_zone, on_module_config_change

This means: when this module's primary deploys (or its config
changes, or a new system joins any of these zones), celilo will
run the 'dns-client-config' Ansible role on every system in
those zones.

Approve this base-module aspect? [y/N]
```

For non-interactive contexts (e2e tests, scripted setups), the
import command takes `--accept-aspects` to skip the prompt:

```
$ celilo module import knot-unbound-internal --accept-aspects
✔ Imported knot-unbound-internal v1.2.0 (base-module aspect approved)
```

The flag covers the aspect block of the module being imported.
There is no global "approve everything forever" — each
module's aspects are approved at its import.

Approval is recorded in the celilo DB alongside the module
import. Subsequent re-imports of the same version don't re-prompt
(but version upgrades that change the aspect MUST re-prompt — see
D7). Operators retain final control via the same "what's
installed?" surface they use for any other module.

**Rationale:** zones a module touches are a property of the module,
not an operator policy decision. The operator's role is consent
("yes, I trust this module to do that"), not configuration
("apply it in zone X but not Y"). Per-deploy opt-in adds
complexity without solving a real problem — operators who don't
want a module's aspect running just don't import the module.

### D3. Per-zone awareness inside the aspect

Each base-module aspect's Ansible role receives the target
system's zone as a variable and can branch on it. Example:

```yaml
# modules/knot-unbound-internal/base-module-aspect/ansible/roles/dns-client-config/tasks/main.yml
---
- name: Set internal DNS resolver
  ansible.builtin.copy:
    dest: /etc/resolv.conf
    content: "nameserver {{ knot_unbound_internal_ip }}\n"
    owner: root
    mode: "0644"
  when: target_zone in ['dmz', 'app', 'secure', 'internal']
```

The framework passes `target_zone` as a fact so per-zone branches
work without operator-visible plumbing. Aspect authors that need
to skip particular systems (e.g., the system running the primary
itself) can add their own `when:` guards using capability data or
inventory facts — the framework doesn't formalize a skip-self
mechanism.

### D4. Fan-out triggers are module-declared

#### When fleet deployments happen, ALL relevant aspects fire

A fleet-deployment event isn't scoped to "the module that caused
it". When `on_new_system_in_zone` fires for a new Pi joining the
`app` zone, EVERY approved aspect whose `applicable_zones`
includes `app` runs on that new Pi — knot's DNS aspect, chrony's
NTP aspect, the LGTM-stack's promtail aspect, all of them. The
new system gets fully configured on join, in a single
fleet-deployment pass.

This applies to every trigger:
- `on_install` of module X kicks off X's own aspect, but also
  re-evaluates whether other modules' aspects need to re-run if
  something X just installed affects them.
- `on_new_system_in_zone` runs every aspect targeting that zone.
- `celilo fleet redeploy` (D4 surface, below) runs every
  approved aspect everywhere.

The framework owns the orchestration so individual modules don't
have to coordinate with each other — they just declare what
they need (triggers + applicable_zones) and the framework calls
them at the right times.

#### Trigger set

The module's manifest declares which events should cause its
base-module aspect to fan out. Different modules have different
needs:

| Module | Reasonable triggers |
|---|---|
| knot-unbound-internal | `on_install` (after primary deploy, push DNS config to fleet); `on_new_system_in_zone` (when a system joins a target zone); `on_module_config_change` (DNS server's IP changed) |
| A `/etc/hosts`-based DNS aspect | All of the above PLUS `on_aspect_change` (anytime the hosts list changes, push to fleet) |
| chrony | `on_install` + `on_new_system_in_zone` — NTP config rarely changes |
| loki-promtail | `on_install` + `on_new_system_in_zone` + `on_module_config_change` (if collector address moves) |

Proposed trigger set (manifest-level):

- `on_install`: after the primary deploy *successfully* completes.
  A primary that fails midway does NOT trigger the aspect — keeps
  the fleet from drifting toward an inconsistent state.
- `on_new_system_in_zone`: when a system is added to a target zone
  (via `celilo machine add` or container_service provisioning).
  Requires celilo to emit this event from the machine-add /
  provision paths — small wiring change.
- `on_aspect_change`: when the aspect role's *content* changes
  (module upgrade that modified the role files). Re-runs the
  aspect on existing target systems.
- `on_module_config_change`: when relevant config of the *primary*
  module changes (e.g., the DNS server's IP). Re-runs the aspect
  so client systems pick up the new server address.
- `on_capability_data_change`: when a capability data field the
  aspect *consumes* changes upstream — see walk-through below.
- Operator manual: the `celilo fleet` command surface (below).

#### Operator-driven re-runs: `celilo fleet ...`

The operator command surface for interacting with fleet
deployments:

- `celilo fleet list` — list every approved aspect across all
  imported modules, its `applicable_zones`, and its triggers.
- `celilo fleet status` — for each system, show which aspects
  last applied to it, when, and the result (success / failed /
  not-yet-applied).
- `celilo fleet redeploy` — force a re-run of every approved
  aspect across the fleet. Idempotent (aspects are idempotent
  by contract). The "I changed the world, push everything"
  button.
- `celilo fleet redeploy <module>` — narrower: re-run only the
  named module's aspect. Useful for targeted recovery from a
  partial-failure record (see Partial fan-out failure below).

The `celilo fleet redeploy` surface replaces the earlier
`celilo aspect apply <module>` proposal — `fleet` is the natural
namespace for "operations that touch every system" and aligns
with the user's mental model.

#### Walk-through: `on_capability_data_change`

This trigger fires when a capability data field that *this*
aspect's role consumes is updated by some OTHER module's deploy.

Concrete scenario:

1. `caddy` provides a capability `public_web` with data that
   includes `caddy.internal_ip`.
2. A hypothetical `firewall-egress-rules` module's base-module
   aspect needs to know `caddy.internal_ip` to set up an outbound
   firewall rule on each fleet system allowing it to reach caddy.
   The role consumes `{{ caddy_internal_ip }}` from capability
   data.
3. Today's state: caddy is at 10.0.10.10. `firewall-egress-rules`
   has fanned its aspect out, every system's iptables permits
   outbound to 10.0.10.10.
4. Operator re-deploys caddy on a new system at 10.0.10.20 (
   migration to bigger hardware). caddy's `public_web.internal_ip`
   in the capability table changes from `10.0.10.10` to
   `10.0.10.20`.
5. **`on_capability_data_change` fires** on every aspect that
   consumed `public_web.internal_ip`. `firewall-egress-rules`
   re-runs its aspect across the fleet, updating each system's
   iptables to allow outbound to 10.0.10.20.

Without this trigger, the operator has to manually run `celilo
fleet redeploy firewall-egress-rules` after caddy moves; with it,
the fleet stays consistent automatically.

(For Phase 1 the only triggers we need are `on_install` and
`on_new_system_in_zone`. The richer set including
`on_capability_data_change` is Phase 2+.)

#### Partial fan-out failure

If an aspect successfully runs on 5 systems and fails on the 6th
(e.g., SSH timeout, Ansible task error):

- celilo records the deploy as **failed** — the operator should
  see a clear "fleet deployment failed on system N" message.
- celilo does NOT retry. Aspects are expected to be idempotent;
  a re-run via `celilo fleet redeploy <module>` is the operator's
  call.
- The 5 systems that succeeded keep their new config; no
  rollback. Aspects converge forward.
- A "fleet failure" record is persisted so future events
  (`on_new_system_in_zone` on the failed system, say) can surface
  it.

### D5. Reconciliation against Proxmox

For LXCs created via Proxmox terraform, Proxmox owns:
- Network L2/L3 (IP, gateway, netmask, VLAN)
- Hostname
- DNS resolver (proxmox_lxc has `nameserver` in its config block)
- SSH key injection
- Base OS template

For settings that overlap with what a base-module aspect manages
(DNS being the key example), the aspect **writes both**:

1. **Ansible writes the running config** on the target LXC
   (`/etc/resolv.conf`). Immediate effect — the system is using
   the new value right now.
2. **The aspect ALSO updates the Proxmox terraform config** so
   the value persists across re-provisioning. This means an
   immediate terraform apply against affected LXCs to update
   the `proxmox_lxc.nameserver` attribute, then a `pct exec`
   or equivalent to ensure the running config matches.

The eager terraform-apply path is the conscious choice: lazy
reconciliation ("Proxmox will pick it up on next re-provision")
would leave a window where a re-provisioned LXC reverts to a
stale resolver, breaking the fleet. Eager is more disruptive
(every affected LXC gets a terraform reconfigure) but ensures
running-state and persisted-state stay synchronized.

For machines in the machine pool (VPS / Pi / bare-metal — no
Proxmox involved), only step 1 applies — the aspect's Ansible
role writes the value, and the operator is responsible for any
cloud-init / re-image bookkeeping on their end.

The split:

| Concern | Proxmox LXCs | Machine pool (VPS / Pi / bare metal) |
|---|---|---|
| Network L2/L3 | Proxmox (terraform vars) | Operator pre-provisioned |
| Hostname | Proxmox (terraform vars) | Operator / cloud-init |
| DNS resolver | **Aspect writes both** (Ansible + Proxmox terraform) | **Aspect writes Ansible** |
| NTP | **chrony aspect** (Ansible) | **chrony aspect** (Ansible) |
| Package mirror | **apt-cache aspect** (Ansible) | **apt-cache aspect** (Ansible) |
| Sysctls / outbound rules | **(any module's aspect)** | **(any module's aspect)** |
| Operator SSH user | Proxmox key injection | Operator pre-provisioned |
| Monitoring/log agent | **monitoring/LGTM aspect** | **monitoring/LGTM aspect** |

### D6. No bootstrap cycle by construction

The original standalone-celilo-base proposal had a circular
dependency: celilo-base wanted DNS config, but the DNS server's
own system was a celilo-base-needing system.

That cycle dissolves in this design because:

- `knot-unbound-internal` declares `applicable_zones: [dmz, app,
  secure, internal]` — its aspect targets ALL zones including
  internal, because internal-zone systems benefit from pointing
  at the internal DNS once it exists.
- The aspect runs on every system in those zones, including the
  knot server itself. Pointing knot at its own resolver address
  is benign — Unbound listens on 127.0.0.1:53 and the local
  resolver query lands on the same process. No loop, no special
  case at the framework level.

### D7. Aspect upgrade, backup, re-approval

Because aspects ship inside the providing module, they get the
same lifecycle as the primary deployment:

- **Upgrade**: `celilo module upgrade <id>` updates BOTH the
  primary deployment and the aspect role. If the aspect content
  changed in this version, the `on_aspect_change` trigger fires
  (D4) and re-runs the aspect on target systems.
- **Re-approval on aspect change**: if a module version upgrade
  changes the aspect's `applicable_zones` or `triggers`, the
  upgrade is blocked until the operator re-approves (same
  prompt as D2's import-time approval). Aspect content changes
  alone don't re-prompt — that's expected module evolution. But
  scope changes (new zones, new triggers) require explicit
  consent.
- **Backup**: the module's `on_backup` hook captures whatever it
  normally would, plus any state the aspect has written.
  Restored from the same per-module backup.
- **Failure semantics**: per D4 partial fan-out failure rules —
  no rollback, idempotent forward-progress.

### D8. Appliance / API-only systems

Some systems celilo "manages" only via API — greenwave is the
canonical case: an ISP-supplied modem with no shell access.
Pushing an Ansible-based aspect to such a system would fail.

The framework handles this with an `api_only: true` attribute on
the machine/container record:

- Set at registration time (`celilo machine add` flag, or by the
  container_service driver when the entry doesn't have an SSH
  surface).
- The aspect runner reads this flag before fan-out and skips
  any system where `api_only: true`.
- v0 ships just the boolean. A broader labeling system (`celilo
  machine label <name> gpu`) is a future expansion that could
  subsume `api_only` along with placement hints for primary
  deploys.

The operator does not get a per-aspect opt-out beyond
`api_only` — that flag is the only escape valve. Systems with
SSH access in a zone the aspect targets will get the aspect.

## Implementation Plan

Phased so the first phase unblocks the forgejo e2e test while
keeping scope contained.

### Phase 1 — minimal aspect support, validated via knot fleet test

Just enough framework to ship a working aspect mechanism, with a
focused e2e test that proves fan-out works before any other test
depends on it.

- Framework support:
  - Manifest schema: optional `base_module_aspect` block (D1).
  - `celilo module import` prompts for aspect approval (D2);
    stores approval in DB; `--accept-aspects` flag for
    non-interactive contexts.
  - `api_only` flag on machine/container records (D8) —
    aspect runner reads + skips.
  - Deploy planner: on successful primary deploy, if the module
    has an approved aspect, run the aspect's Ansible role against
    every non-`api_only` system in `applicable_zones`. Single
    trigger to start: `on_install`.
  - Proxmox reconciliation (D5) — **two-phase**:
    Phase 1 ships the *shape*: manifest schema
    (`base_module_aspect.proxmox_reconcile.tfvars`), planning
    function that resolves tfvar value templates against the
    providing module's context, and an observability layer that
    WARNs the operator listing each affected LXC and the tfvar
    values that would be set. The actual eager terraform-apply
    is **Phase 1c**: it requires a celilo system-config persistence
    layer + per-module terraform-template updates to read from it
    + reconciliation against existing tfvars, none of which the
    Phase 1 simulator e2e exercises (no Proxmox in the simulator).
    The honest move was to ship what's testable now and stage the
    real terraform path for when production rollout brings it
    online.
- `knot-unbound-internal`:
  - Add `base_module_aspect` block to manifest with
    `applicable_zones: [dmz, app, secure, internal]` and
    `triggers: [on_install]` (more triggers in Phase 2).
  - Add `base-module-aspect/ansible/roles/dns-client-config/`
    with a single task that writes `/etc/resolv.conf` from the
    knot server's IP.
- **New focused test**: `modules/knot-unbound-internal/e2e/
  aspect-fanout.test.ts`. Stands up:
  - One internal-zone LXC running knot-unbound-internal.
  - One dmz-zone LXC, one app-zone LXC, one secure-zone LXC —
    none of them running anything else.
  - `celilo module import knot-unbound-internal --accept-aspects`
    then `celilo module deploy knot-unbound-internal`.
  - Asserts `/etc/resolv.conf` on each of the four LXCs contains
    `nameserver <knot-ip>`.
  - Asserts `celilo fleet status` lists the aspect as applied
    successfully on each system.
  No caddy, no authentik, no forgejo. Pure fan-out validation.
  This test ships BEFORE any other test relies on the aspect
  mechanism.

### Phase 1b — forgejo e2e leverages the proven mechanism

Once `aspect-fanout.test.ts` is green, update
`modules/forgejo/e2e/forgejo-deploy.test.ts` stage 1 to:

- Add the internal-zone system for knot-unbound-internal.
- `celilo module import knot-unbound-internal --accept-aspects`.
- `celilo module deploy knot-unbound-internal` — its aspect
  fans out and configures forgejo + authentik + management to
  use knot as their resolver.
- `celilo module deploy forgejo` succeeds because OIDC discovery
  now resolves through the right path.

### Phase 2 — additional triggers and the fleet command surface

- `on_new_system_in_zone`: when a system joins a target zone,
  apply currently-active aspects to it. Requires the machine-add
  /container-provision paths to emit the event. Per D4, ALL
  approved aspects targeting that zone fire on the new system —
  not just one.
- `on_module_config_change`: re-run aspects when relevant primary
  module config changes.
- `on_aspect_change`: when the aspect role files change in a
  module upgrade, re-run the aspect.
- `celilo fleet` command surface: `list`, `status`, `redeploy`,
  `redeploy <module>` per D4.

### Phase 1c — Proxmox terraform persistence (D5 second half)

Land the eager terraform-apply path that the Phase 1 SC5 work
stubbed. The shape and observability are already in place; this
phase wires the persistence layer:

- Decide where the resolved tfvar values live across runs. Likely
  a new `system_config` key shape (e.g.,
  `aspect.proxmox_tfvar.<owning_module_id>.<varname>`).
- Update Proxmox-targeting module terraform templates to read
  these values (with a fallback default for modules deployed
  before any aspect set them).
- Make `executeProxmoxReconcile` actually write the system_config
  rows and invoke per-affected-module terraform-apply.
- E2E coverage: needs a Proxmox-aware simulator (the cele2e
  simulator currently has none). Either build that or validate
  on real hardware as part of production rollout.

### Phase 3 — second real consumer (validates the pattern)

Pick one of: chrony / loki-promtail / apt-cache-ng. Build out the
module with both primary deployment and base-module aspect.
Confirms the pattern composes (two modules' aspects coexisting on
the same systems) and stresses the capability-data-change trigger
if applicable.

### Phase 4 — `on_capability_data_change` trigger

Wire the cross-module reactivity sketched in D4's walk-through:
when one module's capability data changes, dependent aspects
re-fan-out. Requires the event-bus surface for capability data
changes (may already exist; verify).

### Phase 5+ — extensions

- Broader labeling system that subsumes `api_only` (D8).
- Re-approval workflow polish.
- Better operator visibility (`celilo aspect status` showing
  what's running where).

## Testing Strategy

### Unit

- Manifest validator: accept/reject `base_module_aspect` blocks
  per the schema.
- Import approval flow: prompts, records approval, blocks
  upgrade on scope change.
- Aspect runner: given a manifest with an aspect, a set of
  systems with zones, and `api_only` flags, produces the right
  set of Ansible invocations.
- Aspect role: standard Ansible role testing (syntax, lint,
  idempotency via molecule if we adopt it).

### Integration

- **Primary**: `modules/knot-unbound-internal/e2e/aspect-fanout.
  test.ts` (Phase 1) — focused fan-out test with four LXCs
  across all non-internal zones plus the knot server itself.
  Asserts every system gets the right resolv.conf and `celilo
  fleet status` reflects success. This MUST be green before any
  downstream test relies on the aspect mechanism.
- **Downstream**: `modules/forgejo/e2e/forgejo-deploy.test.ts`
  (Phase 1b) — uses the proven mechanism to unblock the OIDC
  discovery path.
- **Future**: a trivial "write-a-file" aspect module test could
  verify the mechanism itself without caring about DNS
  specifics, if knot's aspect ever feels too specialized to
  serve as the general test vehicle.

## Critical Files

- **New** (Phase 1 framework):
  - Schema additions for `base_module_aspect` in
    `apps/celilo/src/manifest/schema.ts`.
  - New service: `apps/celilo/src/services/aspect-runner.ts`
    (executes an aspect role against a target system, handling
    Proxmox terraform reconciliation per D5).
  - Import-flow extension: `apps/celilo/src/cli/commands/module-import.ts`
    grows aspect-approval prompt.
  - DB schema: aspect_approvals table (module_id, version,
    approved_at, approver, scope_hash).
  - `api_only` column on machines / module_infrastructure
    tables.
  - Wiring into `apps/celilo/src/services/module-deploy.ts` for
    the `on_install` trigger.
- **New** (Phase 1 knot-unbound-internal):
  - `modules/knot-unbound-internal/base-module-aspect/ansible/
    roles/dns-client-config/tasks/main.yml`
  - `modules/knot-unbound-internal/e2e/aspect-fanout.test.ts` —
    focused fan-out test (stands up four LXCs across zones,
    asserts each gets the right resolv.conf).
  - Manifest update with `base_module_aspect` block.
- **Reference (read for context)**:
  - `modules/caddy/scripts/setup-network.ts:222` — for the
    pre-existing `dns_internal.registerRecord` flow that primes
    the data the aspect consumes.
  - `apps/celilo/src/services/module-deploy.ts` — for the deploy
    flow this hooks into.
- **Modify (Phase 1b test integration)**:
  - `modules/forgejo/e2e/forgejo-deploy.test.ts` — stage 1 grows
    knot-unbound-internal deploy. Done AFTER the focused
    aspect-fanout test is green.
