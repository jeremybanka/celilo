# LXC DNS at Birth

## Purpose

Every LXC celilo provisions must have a working internal-DNS nameserver the
moment it boots — before Ansible runs `apt update` — independent of which Proxmox
node it lands on, and the interchangeable `dns_internal` providers must behave
identically. DNS-at-birth is infrastructure celilo owns (like vmid, target IP,
and inventory), so celilo's terraform generator injects it into every LXC it
emits rather than requiring module authors to write per-template DNS. Here
"internal" refers to the `dns_internal` capability (the internal face of DNS), not
the `internal` placement zone.

## Requirements

### Requirement: The generator injects nameserver into every LXC

celilo's terraform generator SHALL stamp a `nameserver` attribute into every
`proxmox_lxc` resource it emits, so a provisioned LXC has working DNS at boot
before Ansible runs. Module authors SHALL NOT hand-write DNS terraform in module
templates. Injection SHALL be anchored on the resource's opening line (never
brace-matching nested `rootfs`/`network`/`features` blocks), idempotent (a
resource already declaring the nameserver/lifecycle is left untouched), and target
`proxmox_lxc` resources only.

#### Scenario: Provisioned LXC boots with working DNS

- **WHEN** celilo generates terraform for a module that provisions an LXC
- **THEN** the emitted `proxmox_lxc` resource SHALL carry a `nameserver`
- **AND** the container's `apt update` SHALL succeed at first boot without waiting
  on an Ansible-time DNS repair

### Requirement: The nameserver list is internal-first, public-fallback

celilo SHALL compose the injected nameserver as a space-separated ordered list:
the internal resolver (`dns_internal` IP) as **primary** — it does split-horizon
and recursion, answering both internal FQDNs and external names — followed by the
system public DNS (`dns.primary` / `dns.fallback`) as **secondary** fallback. The
composition and fallback logic SHALL live in one place (the generator), robust to
deploy ordering.

#### Scenario: Internal resolver present

- **WHEN** a `dns_internal` provider is registered at generate time
- **THEN** the injected nameserver list SHALL begin with the internal resolver IP
- **AND** be followed by the system public resolvers as fallback

> **Where the birth list stops applying (celilo#902).** The fallback entries
> protect the window between an LXC booting and its `/etc/resolv.conf` being
> replaced by the `dns_internal` provider's `dns-client-config` aspect, which
> writes the internal resolver ALONE. That handoff used to happen only when the
> provider itself deployed, so a system created afterwards kept the birth list
> indefinitely — which is the defect celilo#902 fixed. It now happens **during
> the creating deploy**, after the SSH wait and before the module's own Ansible
> (`services/module-deploy.ts`, `reconcileAspectsForSystems`).
>
> So on a celilo-provisioned system the fallback covers boot only, not the whole
> `apt update` step, and the internal resolver is a hard dependency from that
> point on. That is a narrower window than this requirement's wording suggests,
> and deliberate: every system the provider had already fanned out to has been
> running with no fallback all along, so this makes new systems consistent with
> the rest of the fleet rather than adding a new dependency.

### Requirement: The bootstrap LXC falls back to public resolvers

When no `dns_internal` provider exists yet (e.g. the first LXC, such as the
resolver provider's own container), the composed nameserver SHALL be the public
resolvers only, so `apt` still works. The `nameserver` attribute SHALL be injected
only when the composed value resolves; otherwise the LXC inherits the node default
and the provider's `dns-client-config` aspect repairs its `/etc/resolv.conf` —
when that provider deploys, or, for a system created after it, during that
system's own deploy (see the note above).

#### Scenario: First LXC before any resolver

- **WHEN** an LXC is provisioned before any `dns_internal` provider is deployed
- **THEN** its nameserver SHALL be the public resolvers (or the node default when
  none is computable)
- **AND** `apt update` SHALL still succeed

### Requirement: Nameserver is birth-only via ignore_changes

The generator SHALL always inject `lifecycle { ignore_changes = [nameserver] }`
into every `proxmox_lxc` resource, making `nameserver` birth-only: terraform sets
it at create and never diffs it again. This SHALL hold even when no `nameserver`
value was injected. Consequently an existing LXC's redeploy plans no in-place
update to `nameserver`, so the create-only terraform safety guard does not trip.
The contract is: terraform owns birth DNS, the aspect owns ongoing DNS.

#### Scenario: Redeploy of an existing LXC plans no nameserver update

- **WHEN** an LXC that was born without (or with a different) nameserver is
  redeployed
- **THEN** terraform SHALL NOT plan an in-place update to `nameserver`
- **AND** the create-only safety guard SHALL NOT reject the redeploy

### Requirement: Both dns_internal providers ship the dns-client-config aspect

Both `dns_internal` providers (`technitium` and `knot-unbound-internal`) SHALL
ship the `dns-client-config` base-module aspect, so they are interchangeable. The
aspect SHALL stamp `/etc/resolv.conf` to point at the `dns_internal` IP on every
system in the relevant zones — including machine-pool systems celilo does not
provision via terraform — providing the durable steady-state DNS guarantee that
agrees with the birth-time nameserver (both point at the `dns_internal` IP, so
they never conflict).

#### Scenario: Aspect repairs resolv.conf fleet-wide

- **WHEN** a `dns_internal` provider is deployed
- **THEN** its `dns-client-config` aspect SHALL stamp `/etc/resolv.conf` to the
  `dns_internal` IP on every system in the relevant zones
- **AND** this SHALL work identically whichever provider (technitium or
  knot-unbound-internal) is in use
