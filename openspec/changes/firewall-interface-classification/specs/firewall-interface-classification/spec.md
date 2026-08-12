## ADDED Requirements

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

celilo SHALL assign each interface on a firewall host exactly one role — `zone`, `acknowledged`, `external`, or `alien` — resolved in that order, first match winning.

`alien` SHALL mean *unaccounted for*: an interface celilo cannot attribute to any declaration. It SHALL NOT be conflated with `external`.

An interface SHALL NOT be reported as `external` merely because celilo failed to match it to a zone. Before this change, `detectZoneFromIp` returned `external` on no-match, so three RFC1918 gateway legs on a single firewall were each labelled external while the honest answer had no spelling at all.

#### Scenario: A declared zone leg

- **WHEN** an interface's address falls inside `network.<zone>.subnet` for a zone in this firewall's declared `zones`
- **THEN** its role SHALL be `zone`, naming that zone

#### Scenario: A private address in no declared zone

- **WHEN** an interface holds an RFC 1918 address that no declared zone subnet contains, and it is neither acknowledged nor depended upon
- **THEN** its role SHALL be `alien`
- **AND** it SHALL NOT be reported as `external`

#### Scenario: A publicly routable address in no declared zone

- **WHEN** an interface holds a publicly routable address that no declared zone subnet contains
- **THEN** its role SHALL be `external`

#### Scenario: Every interface on a firewall with nothing declared

- **WHEN** a firewall is classified before any zone has been declared for it
- **THEN** every interface not acknowledged, depended upon, or publicly routable SHALL be `alien`
- **AND** the classification SHALL be reported rather than acted upon (see the enforcement requirements below)

### Requirement: celilo never classifies an interface it depends on as alien

The interface carrying the firewall's default route, and the interface holding its management address (`firewall_ip`), SHALL be self-acknowledged by celilo and SHALL NOT classify as `alien`, regardless of what else is declared.

Disabling the firewall's own uplink or its own management path is never the intent, whatever the declarations say.

When such an interface is not otherwise accounted for, celilo SHALL report it as self-acknowledged and undeclared — a **warning**, not a refusal. Refusing would block every subsequent deploy on that firewall while the interface goes on working normally.

This covers only what celilo can prove it depends on. An interface that is load-bearing for reasons celilo has not been told — an administrative tunnel whose network is undeclared and which does not carry the default route — is NOT covered.

#### Scenario: The default-route interface is undeclared

- **WHEN** the interface carrying the default route matches no declared zone subnet
- **THEN** it SHALL classify as `acknowledged`, attributed to celilo
- **AND** a warning SHALL name it and say it should be declared
- **AND** the converge SHALL NOT refuse

#### Scenario: The management interface is undeclared

- **WHEN** the interface holding `firewall_ip` matches no declared zone subnet
- **THEN** it SHALL classify as `acknowledged`, attributed to celilo
- **AND** it SHALL NOT be disabled under enforcement

### Requirement: A carrier-grade-NAT address is never the external edge

An interface whose address is in RFC 6598 space SHALL NOT be selected as a firewall's external edge. A firewall with no other candidate SHALL report no external edge and delegate exposure to an upstream firewall, which is celilo's existing behaviour for a firewall that does not own an external edge.

No `exposeService` result, no `dns_registrar.registerHost({ip})` argument, and no public DNS record SHALL carry a carrier-grade-NAT address.

Such an interface SHALL NOT be disabled. It normally carries the default route, and is therefore covered by celilo's self-acknowledgement.

When there is no upstream firewall to delegate to, `exposeService` SHALL fail, and the failure SHALL name carrier-grade NAT as the reason. "No external interface found" does not convey that the uplink holds an address the caller can see.

#### Scenario: Firewall behind carrier-grade NAT with an upstream

- **WHEN** a firewall's only internet-facing interface holds a `100.64.0.0/10` address and an upstream firewall is available
- **THEN** the firewall SHALL report no external edge
- **AND** exposure SHALL be delegated upstream, returning the upstream's external address

#### Scenario: Firewall behind carrier-grade NAT with no upstream

- **WHEN** no upstream firewall is available
- **THEN** `exposeService` SHALL fail
- **AND** the message SHALL name carrier-grade NAT and the address observed

#### Scenario: The carrier-NAT interface is not disabled

- **WHEN** a firewall's uplink holds a carrier-grade-NAT address
- **THEN** that interface SHALL NOT classify as `alien`
- **AND** it SHALL keep its default route and its egress translation

#### Scenario: Both a publicly routable and a carrier address

- **WHEN** a firewall holds one publicly routable and one carrier-grade-NAT interface
- **THEN** the publicly routable one SHALL be the external edge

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

### Requirement: Enforcement is per-firewall, off by default, and never self-enabling

Each firewall SHALL carry an interface policy of `report` or `enforce`, defaulting to `report`, including on first deploy.

Under `report`, a converge SHALL classify every interface, report the result, and change nothing.

The transition to `enforce` SHALL require an explicit operator act on one named firewall, which SHALL first present the current classification and the exact set of interfaces that would be disabled. It SHALL be raised as an event-bus interview question, never a direct CLI prompt, so it is answerable headlessly and by an automated responder. **No converge SHALL change the policy.**

#### Scenario: First deploy of a firewall with undeclared interfaces

- **WHEN** a firewall is deployed for the first time and holds interfaces celilo cannot attribute
- **THEN** the policy SHALL be `report`
- **AND** every alien interface SHALL be named in the converge output alongside how to resolve it
- **AND** no interface SHALL be disabled and no converge SHALL be refused on account of it

#### Scenario: Enabling enforcement

- **WHEN** an operator enables enforcement for a firewall
- **THEN** the current classification SHALL be presented first, listing what would be disabled
- **AND** confirmation SHALL be requested through the event-bus interview
- **AND** the policy SHALL be persisted only after confirmation

#### Scenario: An unattended converge on a report-mode firewall

- **WHEN** a converge fires from a timer, the registry-poll CD, or an unrelated module deploy
- **THEN** it SHALL NOT enable enforcement
- **AND** it SHALL NOT disable any interface

### Requirement: An enforced alien interface is disabled by rules first, then link

Under `enforce`, the rendered ruleset SHALL contain `INPUT` and `FORWARD` DROP rules for each alien interface, and the converge SHALL then bring the link down.

Refusing to forward is insufficient on its own: `FORWARD` never sees traffic addressed to the firewall itself, and the firewall's `INPUT` policy is `ACCEPT`, so an interface that is up but not forwarding still terminates connections to every service on the firewall host. Holding an address on an untrusted segment is the exposure.

The per-interface DROP rules SHALL be rendered without changing the `INPUT` chain's policy.

The link SHALL be brought down only **after** the ruleset has been applied successfully. Applying in the other order opens a window with neither protection nor connectivity, and leaves a link down after a ruleset that validated badly and rolled back.

Link state is runtime state and is not reboot-persistent; the DROP rules are, because writing `rules.v4` is the reboot-persistence. After a reboot an alien link returns and remains isolated by the persisted rules.

#### Scenario: Alien interface under enforcement

- **WHEN** a converge runs with policy `enforce` and an alien interface is present
- **THEN** the rendered ruleset SHALL DROP that interface's traffic on both `INPUT` and `FORWARD`
- **AND** the `INPUT` chain policy SHALL remain unchanged
- **AND** the link SHALL be brought down after the ruleset applies

#### Scenario: Ruleset apply fails

- **WHEN** the rendered ruleset fails validation or is rolled back
- **THEN** no link SHALL be brought down

#### Scenario: After a reboot

- **WHEN** the firewall reboots and an alien interface's link returns up
- **THEN** the persisted ruleset SHALL still DROP its traffic on `INPUT` and `FORWARD`

### Requirement: An operator can acknowledge an interface celilo cannot attribute

An operator SHALL be able to mark a named interface on a named firewall as acknowledged, with a recorded reason. An acknowledged interface SHALL classify as `acknowledged` and SHALL NOT be disabled.

Acknowledgements SHALL be listed in `celilo audit` alongside their reason and SHALL be withdrawable.

This exists so that "I know what this is and celilo does not" is expressible without either declaring a fictitious zone or leaving enforcement off for the whole firewall.

#### Scenario: Acknowledging an alien interface

- **WHEN** an operator acknowledges an interface with a reason
- **THEN** its role SHALL become `acknowledged`
- **AND** it SHALL NOT be disabled under `enforce`
- **AND** the acknowledgement and its reason SHALL appear in `celilo audit`

#### Scenario: Withdrawing an acknowledgement

- **WHEN** an acknowledgement is withdrawn and nothing else accounts for the interface
- **THEN** it SHALL classify as `alien` again

### Requirement: Classification is recomputed; declarations and authorization are persisted

The classification of a firewall's interfaces SHALL be recomputed at every converge from the current declarations and the live interface table. It SHALL NOT be stored on the machine record.

A stored classification is a cached copy of a fact and is wrong as soon as a zone is declared, a module deploys, or a NIC is added. Only statements of intent SHALL be persisted: the firewall's declared zones and their addresses, `network.<zone>.subnet`, operator acknowledgements, and the enforcement policy.

#### Scenario: A zone is declared after the firewall was deployed

- **WHEN** `network.<zone>.subnet` is set for a zone the firewall holds a leg on and the zone is added to its declared list
- **THEN** the next converge SHALL classify that leg as `zone` with no re-detection step

#### Scenario: A new interface appears on an enforcing firewall

- **WHEN** an interface celilo cannot attribute appears on a firewall whose policy is `enforce`
- **THEN** it SHALL be disabled
- **AND** a bus event and an alert SHALL be emitted naming the firewall and the interface, so the action is visible after the fact

### Requirement: Interface classification is reported where an operator already looks

`celilo audit` SHALL report each firewall's interface classification: the role of every interface, every alien interface by name and address, the enforcement policy, every acknowledgement with its reason, any interface celilo self-acknowledged because it depends on it, and any firewall whose uplink holds a carrier-grade-NAT address.

The condition that produced `fw-keeper.sh` was not that celilo lacked information — it was that celilo said nothing. An alien interface that is never surfaced is an unowned network waiting to be discovered as an outage.

#### Scenario: A firewall with alien interfaces in report mode

- **WHEN** `celilo audit` runs against a firewall with unattributed interfaces
- **THEN** each SHALL be reported by name and address
- **AND** the report SHALL state that enforcement is off and what enabling it would disable

#### Scenario: A fully declared firewall

- **WHEN** every interface resolves to `zone`, `acknowledged`, or `external`
- **THEN** the audit SHALL report no interface findings
