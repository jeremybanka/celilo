## ADDED Requirements

### Requirement: A registration records the consumer that made it

Every framework-injected store SHALL stamp the calling consumer's module id on the
rows it writes, by construction. The store stamps; the provider never supplies it,
so a registration cannot be attributed to the wrong module.

`port_forwards` SHALL gain a `registered_by` column, and that column SHALL be part
of the uniqueness constraint. Ownership is a SET, not a label: two owners of the
same forward are two rows, and the rule survives until the last module that wants
it is gone. An owner column OUTSIDE the index would let one consumer's write
replace another's row, and removing one consumer would delete a rule another still
needs.

Because two owners can produce identical rules, ruleset rendering SHALL deduplicate
on the rendered rule tuple.

#### Scenario: Two consumers own the same forward

- **WHEN** two modules expose the same internal IP, port, protocol and ingress IP
- **THEN** the store SHALL hold two rows, one per owner
- **AND** the rendered ruleset SHALL contain that DNAT rule once

#### Scenario: Removing one owner leaves the other's rule standing

- **WHEN** one of two owners of a forward is removed
- **THEN** only that owner's row SHALL be deleted
- **AND** the forward SHALL still be rendered

### Requirement: A consumer's write declares its complete set

A write SHALL REPLACE the calling consumer's rows rather than add to them.

`exposeService({ internalIp, ports, protocol, ingressIp })` means "these are all my
forwards for this target": it SHALL replace the consumer's rows for
`(internalIp, protocol, ingressIp)`. A consumer that exposed `:8080` and redeploys
exposing `:9090` SHALL end with one forward, not two.

`registerTrustedSource` SHALL take a list of subnets and replace the consumer's set
for that firewall.

Removal is then the same operation with an empty set, which is what
`on_consumer_removed` converges to — one primitive, two callers.

The replace is scoped to `(consumer, internalIp, protocol, ingressIp)`, so a
consumer can only ever withdraw its own rows for a target it is actively naming.

A residual gap is accepted and named rather than hidden: a consumer that stops
exposing a target ENTIRELY — its internal IP changes, or it drops a host — leaves
rows for the old target, because no call arrives to declare that target's set
empty. Those rows die on the consumer's removal.

#### Scenario: A shorter port list drops the missing forwards

- **WHEN** a module that exposed ports 8080 and 8081 redeploys exposing only 9090
- **THEN** its forwards for 8080 and 8081 SHALL be gone
- **AND** its forward for 9090 SHALL exist

#### Scenario: A replace does not touch another consumer's rows

- **WHEN** a consumer replaces its set for a target another consumer also exposes
- **THEN** the other consumer's rows for that target SHALL be unchanged

#### Scenario: Trusted sources are replaced as a set

- **WHEN** a consumer registers a shorter list of trusted subnets than it did before
- **THEN** the subnets it no longer names SHALL lose their reach

## MODIFIED Requirements

### Requirement: Expose request and result contract

`exposeService()` SHALL accept the internal IP to expose, the ports (individual
values or ranges), an optional protocol (default TCP), and a human-readable
description. It SHALL return the public IP the service is reachable at and the NAT
IP on the firewall's own network.

The capability SHALL also provide `listExposedServices()` to enumerate services
currently exposed through a firewall.

The capability SHALL NOT offer `unexposeService()` or `withdrawTrustedSource()`.
Withdrawal is the provider's job, performed from its own `on_consumer_removed`;
the implementations survive as internal functions the provider calls. Leaving them
on the consumer-facing surface would run every withdrawal twice once the provider
also withdraws, and it is how a consumer's teardown came to reach into a provider
and forget itself.

`supportsTrustedSources()` and `requireTrustedSources()` are unaffected: they probe
`registerTrustedSource`, not the withdrawal.

#### Scenario: Exposed result carries the reachable address

- **WHEN** `exposeService()` completes successfully
- **THEN** it SHALL return the public `externalIp` at which the service is
  reachable, so the caller can register that address in DNS

#### Scenario: A consumer cannot withdraw its own exposure

- **WHEN** a module's teardown script calls `unexposeService()`
- **THEN** it SHALL NOT compile, because the method is not on the capability
