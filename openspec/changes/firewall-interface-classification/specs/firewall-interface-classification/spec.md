## ADDED Requirements

### Requirement: An address is classified independently of celilo's declarations

celilo SHALL classify an IPv4 address into exactly one address class — `public`, `private`, `carrier`, `reserved`, or `invalid` — from the address alone, with no reference to any zone, subnet, or module state.

`carrier` (RFC 6598, `100.64.0.0/10`) SHALL be a class of its own, neither `private` nor `public`. Both conflations produce a live defect: classified `private`, a firewall behind carrier-grade NAT loses its egress path; classified `public` — the behaviour before this change — it publishes an unreachable address to public DNS and no in-fleet check can detect it.

The RFC 5737 documentation ranges SHALL classify as `public`. They are globally-routable-shaped unicast that is merely unallocated.

There SHALL be exactly one implementation, in `@celilo/capabilities`, used by both the celilo backend and every firewall provider module. A second implementation is the defect this requirement exists to prevent.

#### Scenario: RFC 1918 address

- **WHEN** an address in `10/8`, `172.16/12`, or `192.168/16` is classified
- **THEN** its class SHALL be `private`

#### Scenario: Carrier-grade NAT address

- **WHEN** an address in `100.64.0.0/10` is classified
- **THEN** its class SHALL be `carrier`
- **AND** it SHALL NOT be reported as `public`

#### Scenario: Loopback, link-local, multicast, and reserved

- **WHEN** an address in `0/8`, `127/8`, `169.254/16`, `224/4`, or `240/4` is classified
- **THEN** its class SHALL be `reserved`

#### Scenario: Malformed input

- **WHEN** a string that does not parse as a dotted-quad IPv4 address is classified
- **THEN** its class SHALL be `invalid`
- **AND** no other class SHALL be returned by guessing

### Requirement: An interface's role is resolved against celilo's declarations, in a defined order

celilo SHALL assign each interface on a firewall host exactly one role — `owned`, `zone`, `acknowledged`, `external`, `carrier-edge`, or `alien` — resolved in that order, first match winning.

`alien` SHALL mean *unaccounted for*: an interface celilo cannot attribute to any declaration. It SHALL NOT be conflated with `external`.

An interface SHALL NOT be reported as `external` merely because celilo failed to match it to a zone. Before this change, `detectZoneFromIp` returned `external` on no-match, so three RFC1918 gateway legs on a single firewall were each labelled external while the honest answer had no spelling at all.

#### Scenario: A declared zone leg

- **WHEN** an interface's address falls inside `network.<zone>.subnet` for a zone in this firewall's declared `zones`
- **THEN** its role SHALL be `zone`, naming that zone

#### Scenario: A module-owned interface

- **WHEN** a module has registered this interface by name
- **THEN** its role SHALL be `owned`, naming the registering module
- **AND** this SHALL take precedence over every address-derived role, because a module that owns a device knows more than any address heuristic and the device may hold an address in no celilo subnet at all

#### Scenario: A private address in no declared zone

- **WHEN** an interface holds an RFC 1918 address that no declared zone subnet contains, and no module owns it, and the operator has not acknowledged it
- **THEN** its role SHALL be `alien`
- **AND** it SHALL NOT be reported as `external`

#### Scenario: A zone leg that happens to hold a public address

- **WHEN** an interface's address is publicly routable AND falls inside a declared zone's subnet
- **THEN** its role SHALL be `zone`, not `external`

#### Scenario: Every interface on a firewall with nothing declared

- **WHEN** a firewall is classified before any zone has been declared for it
- **THEN** every interface not matched by ownership, acknowledgement, or address class SHALL be `alien`
- **AND** the classification SHALL be reported rather than acted upon (see the enforcement requirements below)

### Requirement: A carrier-grade-NAT edge is usable for egress and never publishable

An interface whose address class is `carrier` SHALL be assigned the role `carrier-edge`. It SHALL be treated as `external` for egress purposes — it may carry the default route, it is translated, and it is never `alien`.

It SHALL NEVER be reported as a firewall's external edge. No `exposeService` result, no `dns_registrar.registerHost({ip})` argument, and no public DNS record SHALL carry a `carrier-edge` address.

A firewall whose only internet-facing interface is a `carrier-edge`, with no upstream firewall celilo can drive, SHALL report that inbound exposure from that firewall is not possible. Reporting no external edge is a correct and already-supported state; silently publishing an unreachable address is not.

#### Scenario: Firewall behind carrier-grade NAT

- **WHEN** a firewall's only internet-facing interface holds a `100.64.0.0/10` address
- **THEN** the firewall SHALL report no external edge
- **AND** the interface SHALL still carry the default route and receive egress translation
- **AND** the interface SHALL NOT be classified `alien` or disabled

#### Scenario: Exposure attempted from behind carrier-grade NAT

- **WHEN** a module calls `exposeService` on a firewall whose only edge is `carrier-edge` and no upstream firewall is available
- **THEN** the call SHALL fail with a message naming carrier-grade NAT as the reason
- **AND** it SHALL NOT return the carrier-NAT address as `externalIp`

#### Scenario: Both a public and a carrier address

- **WHEN** a firewall holds one `public` and one `carrier` interface
- **THEN** the `public` one SHALL be the external edge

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

### Requirement: Enforcement refuses rather than disabling an interface celilo can prove is load-bearing

Under `enforce`, a converge SHALL refuse — applying nothing — if the alien set contains the interface holding the firewall's management address, the default-route interface, or an interface whose address is inside the control-plane subnet or any registered trusted-source subnet.

It SHALL refuse rather than skipping those and enforcing the remainder: a partial enforcement is a policy the operator did not choose.

This floor covers only what celilo can prove. An interface that is load-bearing for reasons celilo has not been told — an administrative tunnel that no module owns and no declared subnet contains — is NOT protected by it. The protection for that case is that enforcement is off by default and enabling it presents the list first.

#### Scenario: The management interface classifies alien

- **WHEN** the interface holding `firewall_ip` would be disabled
- **THEN** the converge SHALL refuse, naming the interface
- **AND** no other alien interface SHALL be disabled in that converge

#### Scenario: The default-route interface classifies alien

- **WHEN** the interface carrying the default route would be disabled
- **THEN** the converge SHALL refuse, naming it

#### Scenario: A trusted source's own interface classifies alien

- **WHEN** an alien interface's address falls inside the control-plane subnet or a registered trusted-source subnet
- **THEN** the converge SHALL refuse, naming the subnet and what registered it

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

A stored classification is a cached copy of a fact and is wrong as soon as a zone is declared, a module deploys, or a NIC is added. Only statements of intent SHALL be persisted: the firewall's declared zones and their addresses, `network.<zone>.subnet`, module interface registrations, operator acknowledgements, and the enforcement policy.

#### Scenario: A zone is declared after the firewall was deployed

- **WHEN** `network.<zone>.subnet` is set for a zone the firewall holds a leg on and the zone is added to its declared list
- **THEN** the next converge SHALL classify that leg as `zone` with no re-detection step

#### Scenario: A module claims an interface after the firewall was deployed

- **WHEN** a module registers an interface that previously classified `alien`
- **THEN** the next converge SHALL classify it as `owned`

#### Scenario: A new interface appears on an enforcing firewall

- **WHEN** an interface celilo cannot attribute appears on a firewall whose policy is `enforce`
- **THEN** it SHALL be disabled
- **AND** a bus event and an alert SHALL be emitted naming the firewall and the interface, so the action is visible after the fact

### Requirement: Interface classification is reported where an operator already looks

`celilo audit` SHALL report each firewall's interface classification: the role of every interface, every alien interface by name and address, the enforcement policy, every acknowledgement with its reason, and any firewall whose only edge is carrier-grade NAT.

The condition that produced `fw-keeper.sh` was not that celilo lacked information — it was that celilo said nothing. An alien interface that is never surfaced is an unowned network waiting to be discovered as an outage.

#### Scenario: A firewall with alien interfaces in report mode

- **WHEN** `celilo audit` runs against a firewall with unattributed interfaces
- **THEN** each SHALL be reported by name and address
- **AND** the report SHALL state that enforcement is off and what enabling it would disable

#### Scenario: A fully declared firewall

- **WHEN** every interface resolves to `zone`, `owned`, `acknowledged`, or `external`
- **THEN** the audit SHALL report no interface findings
