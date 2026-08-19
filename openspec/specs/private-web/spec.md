# Private Web

## Purpose

`private_web` gives a module HTTP ingress reachable from inside the fleet and from
nowhere else: no port opened through the firewall, no public DNS record, names
registered in the internal DNS view only.

It is a sibling of `public_web`, not a flag on it. `public_web` treats an
unreachable route as a deploy failure and publishes a public record precisely to
prevent one; a flag inverting that invariant would make the thing it refuses into
the thing it is asked for. The call surface is nevertheless shared, so a consumer
written against `private_web ?? public_web` works against either.

Two consequences fall out of having no public ingress and are specified here rather
than left to be discovered: the certificate has to come from an internal authority
whose CA the capability can hand to a consumer, and a service published this way is
unreachable to a device not yet on the fleet's network — which matters most when
that service is how a device joins.

## Requirements

### Requirement: A module can be served to the fleet and to nothing else

A module SHALL be able to obtain HTTP ingress that is reachable from inside the
fleet and NOT from the public internet, through a `private_web` capability.

A `private_web` provider SHALL NOT expose a port through the firewall, and SHALL
NOT publish a public DNS record for a hostname it serves. Names it serves SHALL
be registered in the fleet's internal DNS view.

This is a SIBLING of `public_web`, not an option on it. `public_web` treats an
unreachable route as a deploy failure and publishes a public record to prevent
one; inverting that invariant with a flag would make the thing it refuses into
the thing it is asked for.

#### Scenario: A consumer is served without public ingress

- **WHEN** a module registers a route through `private_web`
- **THEN** the route SHALL be reachable from inside the fleet
- **AND** no port SHALL be exposed through the firewall for it
- **AND** no public DNS record SHALL be published for its hostname

#### Scenario: The same consumer code can target either ingress

- **WHEN** a module is written against `private_web ?? public_web`
- **THEN** its `publishStaticSite` and `registerReverseProxy` calls SHALL be
  valid against both capabilities without branching

#### Scenario: Routes are withdrawn with the module

- **WHEN** a module that registered private routes is removed
- **THEN** its routes SHALL be withdrawn
- **AND** routes belonging to other modules SHALL be unaffected

### Requirement: The ingress certificate is issued internally and its CA is obtainable

Because there is no public ingress, a `private_web` provider SHALL NOT obtain a
certificate by a challenge that requires inbound public reachability. It SHALL
serve a certificate issued by an internal authority.

The capability SHALL expose that authority's certificate so a consumer can
deliver it to whoever must trust the ingress.

#### Scenario: A consumer bundles the CA certificate for its users

- **WHEN** a consumer serves a downloadable bundle to a person who will use the
  private site
- **THEN** the consumer SHALL be able to obtain the internal CA certificate from
  the capability and include it

#### Scenario: Certificate acquisition does not require public ingress

- **WHEN** a private ingress starts serving a hostname
- **THEN** it SHALL NOT require an inbound connection from the public internet
  to obtain its certificate

### Requirement: Enrolment reach is a stated limitation, not a discovered one

A service published only through `private_web` is unreachable to a device that
is not yet on the fleet's network. Where that service is what a device uses to
JOIN the fleet, the reachable-from path SHALL be documented rather than left to
be discovered.

#### Scenario: The bootstrap limitation is documented

- **WHEN** a module is published through `private_web` and is the means by which
  a device gains fleet access
- **THEN** its README SHALL state which network a person must already be on to
  reach it
