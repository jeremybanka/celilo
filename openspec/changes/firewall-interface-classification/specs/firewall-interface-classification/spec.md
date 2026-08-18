## ADDED Requirements

> **Amended 2026-08-13.** The `acknowledged` role, the operator acknowledgement
> command, and the `report`/`enforce` policy are removed; carrier-grade NAT
> becomes a blocking error rather than a delegation fallback; and two
> requirements are added (the default-route invariant and the interface
> baseline). See design.md "Amendments" for the reasoning behind each.


### Requirement: Public routability is decided by the address alone

celilo SHALL decide whether an IPv4 address is publicly routable from the address alone, with no reference to any zone, subnet, or module state.

An address SHALL NOT be publicly routable when it falls in RFC 1918 space, RFC 6598 carrier-grade NAT space (`100.64.0.0/10`), loopback, link-local, multicast, or the reserved ranges. Everything else that parses SHALL be publicly routable.

Carrier-grade NAT is excluded because such an address cannot tell a firewall its real external address: it belongs to the carrier and is shared with other subscribers. Before this change it was treated as publicly routable, so celilo returned it from `exposeService` and published it in public DNS, and no in-fleet check could detect the failure.

The RFC 5737 documentation ranges SHALL be publicly routable. They are globally-routable-shaped unicast that is merely unallocated.

There SHALL be exactly one implementation, in `@celilo/capabilities`, used by both the celilo backend and every firewall provider module. A second implementation is the defect this requirement exists to prevent.

#### Scenario: RFC 1918 address

- **WHEN** an address in `10/8`, `172.16/12`, or `192.168/16` is tested
- **THEN** it SHALL NOT be publicly routable

#### Scenario: Carrier-grade NAT address

- **WHEN** an address in `100.64.0.0/10` is tested
- **THEN** it SHALL NOT be publicly routable

#### Scenario: Loopback, link-local, multicast, and reserved

- **WHEN** an address in `0/8`, `127/8`, `169.254/16`, `224/4`, or `240/4` is tested
- **THEN** it SHALL NOT be publicly routable

#### Scenario: Documentation range

- **WHEN** an address in `203.0.113.0/24` is tested
- **THEN** it SHALL be publicly routable

#### Scenario: Malformed input

- **WHEN** a string that does not parse as a dotted-quad IPv4 address is tested
- **THEN** the result SHALL be false, and no address SHALL be classified by guessing

### Requirement: An interface's role is resolved against celilo's declarations, in a defined order

celilo SHALL assign each interface on a firewall host exactly one role — `zone`, `external`, or `alien` — resolved in that order, first match winning.

`external` SHALL be a residual, never a subnet match: an interface is `external` when its address is publicly routable and no declared zone has claimed it. There SHALL be no `network.external.subnet`; `external` is not a segment celilo manages.

`alien` SHALL mean *unaccounted for*: an interface celilo cannot attribute to any declaration. It SHALL NOT be conflated with `external`.

An interface SHALL NOT be reported as `external` merely because celilo failed to match it to a zone. Before this change, `detectZoneFromIp` returned `external` on no-match, so three RFC1918 gateway legs on a single firewall were each labelled external while the honest answer had no spelling at all.

#### Scenario: A declared zone leg

- **WHEN** an interface's address falls inside `network.<zone>.subnet` for a zone in this firewall's declared `zones`
- **THEN** its role SHALL be `zone`, naming that zone

#### Scenario: A private address in no declared zone

- **WHEN** an interface holds an RFC 1918 address that no declared zone subnet contains
- **THEN** its role SHALL be `alien`
- **AND** it SHALL NOT be reported as `external`

#### Scenario: A publicly routable address in no declared zone

- **WHEN** an interface holds a publicly routable address that no declared zone subnet contains
- **THEN** its role SHALL be `external`

#### Scenario: Every interface on a firewall with nothing declared

- **WHEN** a firewall is classified before any zone has been declared for it
- **THEN** every interface that is not publicly routable SHALL be `alien`
- **AND** the converge SHALL refuse, because no baseline exists (see the onboarding requirement below)

### Requirement: The default route SHALL leave through the configured upstream zone or `external`

The interface carrying the firewall's default route SHALL classify as the
provider's configured `upstream_zone` or as `external`. `upstream_zone` SHALL
default to `internal` for existing deployments. Any other classification SHALL
be a blocking finding naming the interface and the role it received.

Those are the only two shapes celilo supports: a firewall that owns its WAN
egresses through its own public leg, and a downstream firewall egresses via an
upstream router on an explicitly named transit segment. A distinct `upstream`
role allows protected `internal` workloads to remain behind the firewall instead
of overloading `internal` as transit. A default route anywhere else means the
fleet's egress leaves through a segment celilo cannot describe.

This replaces an earlier requirement under which celilo self-acknowledged whatever interface happened to carry the default route, so that enforcement could not sever it. Stating the invariant directly is stronger: the default-route interface is now in a declared zone by definition, so it can never classify `alien`, so there is nothing for enforcement to sever.

#### Scenario: Default route on the external leg

- **WHEN** the interface carrying the default route classifies `external`
- **THEN** the converge SHALL proceed

#### Scenario: Default route on the configured upstream leg

- **WHEN** `upstream_zone` is `upstream`
- **AND** the interface carrying the default route classifies `upstream`
- **THEN** the converge SHALL proceed

#### Scenario: Existing downstream configuration remains compatible

- **WHEN** `upstream_zone` is omitted
- **AND** the interface carrying the default route classifies `internal`
- **THEN** the converge SHALL proceed

#### Scenario: Default route on any other leg

- **WHEN** the interface carrying the default route classifies as another zone, or as `alien`
- **THEN** the converge SHALL refuse with a blocking finding naming the interface and its role

### Requirement: A carrier-grade-NAT address is refused, not routed around

An interface whose address is in RFC 6598 space SHALL NOT be selected as a firewall's external edge, and SHALL produce a blocking converge finding naming the interface and the address.

celilo SHALL NOT delegate upstream, keep translation, or otherwise proceed on such an interface. It does not know what a carrier interface is for, whether to NAT on it, or what reach it should have, and guessing is what this requirement exists to prevent.

No `exposeService` result, no `dns_registrar.registerHost({ip})` argument, and no public DNS record SHALL carry a carrier-grade-NAT address.

Only ISP equipment holds a carrier address, so this should never arise on a celilo-managed firewall. The e2e simulator manufactured the case by giving the customer firewall an ISP's interface; renumbering the simulated public edge removed it. This requirement is the guard for if it happens anyway, and is deliberately minimal.

#### Scenario: A firewall holds a carrier-grade-NAT interface

- **WHEN** any interface holds a `100.64.0.0/10` address
- **THEN** the converge SHALL refuse with a blocking finding naming the interface and the address
- **AND** no ruleset SHALL be applied

#### Scenario: A carrier address is never an edge

- **WHEN** a firewall's only internet-facing interface holds a `100.64.0.0/10` address
- **THEN** it SHALL NOT be reported as the external edge
- **AND** `exposeService` SHALL NOT return that address

### Requirement: An ambiguous external edge is refused, never guessed

When more than one interface classifies as `external` and the firewall has not designated which is its edge, the converge SHALL refuse with a blocking finding naming every candidate.

Before this change the first non-private address in interface order was selected silently, so a box with two public addresses had its edge chosen by enumeration order with no warning and no way to override.

Designation SHALL reuse the firewall's existing per-zone address configuration (`zone.external.ip`) rather than introducing a new setting.

#### Scenario: Two public addresses, none designated

- **WHEN** a firewall holds two interfaces with publicly routable addresses and no designation
- **THEN** the converge SHALL refuse
- **AND** the refusal SHALL name both interfaces and both addresses
- **AND** no ruleset SHALL be applied

#### Scenario: Two public addresses, one designated

- **WHEN** one of them matches the firewall's configured external-zone address
- **THEN** that interface SHALL be the external edge and the converge SHALL proceed

#### Scenario: Exactly one public address

- **WHEN** a firewall holds exactly one `external` interface
- **THEN** it SHALL be the external edge with no designation required

### Requirement: A module declares the network it creates, not the interface

A module that creates a network interface on a firewall host SHALL declare the **network** the interface serves, by writing `network.<zone>.subnet` to system config. The firewall SHALL then classify that interface by subnet containment, as it classifies every other leg.

The firewall SHALL remain the only authority on what its interfaces are for. There SHALL be no mechanism by which a module names an interface directly and has celilo exempt it: that would let any module hand celilo an allow-list entry for any interface on the box.

A module SHALL declare the network **before** creating the interface. Between creation and declaration the interface is unaccounted for, and a converge firing in that window would classify it `alien`.

#### Scenario: A tunnel module creates its interface

- **WHEN** a module declares its client subnet and then brings up its interface
- **THEN** the firewall's next classification SHALL resolve that interface to the declared zone
- **AND** no interface-specific registration SHALL be required

#### Scenario: Declaration ordering

- **WHEN** a module's install hook runs
- **THEN** the network declaration SHALL be written before the interface is created
- **AND** a converge firing after the declaration SHALL never see the interface as `alien`

#### Scenario: The module is removed

- **WHEN** the declaration is withdrawn and the interface remains
- **THEN** the interface SHALL classify as `alien`
- **AND** under `report` it SHALL be named rather than disabled

### Requirement: What celilo does about an alien interface depends on when it appeared

celilo SHALL distinguish a firewall it is onboarding from one it has already brought to a fully-understood state.

**Onboarding — no baseline recorded.** An interface classifying `alien` SHALL produce a blocking finding naming every unaccounted interface by name and address. The converge SHALL refuse and SHALL apply nothing to the box — no ruleset, no link change. celilo has never understood this device, and acting on ignorance by disabling interfaces on a box it has just met is not permitted.

**After a baseline.** An interface classifying `alien` that is NOT in the recorded baseline SHALL be disabled, and a bus event and alert SHALL be emitted naming the firewall and the interface. An interface that IS in the baseline SHALL NOT be disabled.

There SHALL be no policy toggle. The response follows from what celilo knows, not from a setting.

#### Scenario: Onboarding a firewall with an unaccounted interface

- **WHEN** a firewall with no recorded baseline holds an interface celilo cannot attribute
- **THEN** the converge SHALL refuse, naming it
- **AND** nothing SHALL be applied to the box

#### Scenario: A new interface appears after a baseline

- **WHEN** an interface celilo cannot attribute appears on a firewall with a recorded baseline
- **THEN** it SHALL be disabled
- **AND** a bus event and an alert SHALL be emitted naming the firewall and the interface

#### Scenario: An interface already in the baseline

- **WHEN** a declaration changes such that a baselined interface would now classify `alien`
- **THEN** it SHALL NOT be disabled

### Requirement: The interface baseline records a fully-understood firewall

celilo SHALL record a firewall's interface set as its baseline on the first converge where every interface classifies `zone` or `external` and no blocking finding is produced. The baseline SHALL be persisted in the firewall module's config.

Because onboarding refuses until nothing is alien, a baseline can only ever describe a state an operator brought about deliberately. An interface celilo does not understand cannot be captured into it.

#### Scenario: First clean converge

- **WHEN** every interface classifies `zone` or `external` and there are no findings
- **THEN** the interface set SHALL be recorded as the baseline

#### Scenario: A converge that refuses

- **WHEN** a converge refuses on any blocking finding
- **THEN** no baseline SHALL be recorded

### Requirement: An enforced alien interface is disabled by rules first, then link

For an alien interface that appeared after a baseline, the rendered ruleset SHALL contain `INPUT` and `FORWARD` DROP rules for it, and the converge SHALL then bring the link down.

Refusing to forward is insufficient on its own: `FORWARD` never sees traffic addressed to the firewall itself, and the firewall's `INPUT` policy is `ACCEPT`, so an interface that is up but not forwarding still terminates connections to every service on the firewall host. Holding an address on an untrusted segment is the exposure.

The per-interface DROP rules SHALL be rendered without changing the `INPUT` chain's policy.

The link SHALL be brought down only **after** the ruleset has been applied successfully. Applying in the other order opens a window with neither protection nor connectivity, and leaves a link down after a ruleset that validated badly and rolled back.

Link state is runtime state and is not reboot-persistent; the DROP rules are, because writing `rules.v4` is the reboot-persistence. After a reboot an alien link returns and remains isolated by the persisted rules.

#### Scenario: An alien interface that appeared after a baseline

- **WHEN** a converge runs on a firewall with a baseline and an alien interface is present that is not in it
- **THEN** the rendered ruleset SHALL DROP that interface's traffic on both `INPUT` and `FORWARD`
- **AND** the `INPUT` chain policy SHALL remain unchanged
- **AND** the link SHALL be brought down after the ruleset applies

#### Scenario: Ruleset apply fails

- **WHEN** the rendered ruleset fails validation or is rolled back
- **THEN** no link SHALL be brought down

#### Scenario: After a reboot

- **WHEN** the firewall reboots and an alien interface's link returns up
- **THEN** the persisted ruleset SHALL still DROP its traffic on `INPUT` and `FORWARD`

### Requirement: Classification is recomputed; declarations and authorization are persisted

The classification of a firewall's interfaces SHALL be recomputed at every converge from the current declarations and the live interface table. It SHALL NOT be stored on the machine record.

A stored classification is a cached copy of a fact and is wrong as soon as a zone is declared, a module deploys, or a NIC is added. Only statements of intent SHALL be persisted: the firewall's declared zones and their addresses, `network.<zone>.subnet`, and the interface baseline.

#### Scenario: A zone is declared after the firewall was deployed

- **WHEN** `network.<zone>.subnet` is set for a zone the firewall holds a leg on and the zone is added to its declared list
- **THEN** the next converge SHALL classify that leg as `zone` with no re-detection step

#### Scenario: A new interface appears on an enforcing firewall

- **WHEN** an interface celilo cannot attribute appears on a firewall whose policy is `enforce`
- **THEN** it SHALL be disabled
- **AND** a bus event and an alert SHALL be emitted naming the firewall and the interface, so the action is visible after the fact

### Requirement: Interface classification is reported where an operator already looks

`celilo audit` SHALL report each firewall's interface classification: the role of every interface, every alien interface by name and address, whether a baseline has been recorded, and every blocking finding — a carrier-grade-NAT interface, an ambiguous external edge, or a default route on the wrong leg.

The condition that produced `fw-keeper.sh` was not that celilo lacked information — it was that celilo said nothing. An alien interface that is never surfaced is an unowned network waiting to be discovered as an outage.

#### Scenario: A firewall with alien interfaces in report mode

- **WHEN** `celilo audit` runs against a firewall with unattributed interfaces
- **THEN** each SHALL be reported by name and address
- **AND** the report SHALL state whether a baseline exists, and therefore whether such an interface would be refused or disabled

#### Scenario: A fully declared firewall

- **WHEN** every interface resolves to `zone` or `external`
- **THEN** the audit SHALL report no interface findings
