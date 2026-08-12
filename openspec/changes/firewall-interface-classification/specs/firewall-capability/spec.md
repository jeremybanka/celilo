## ADDED Requirements

### Requirement: A module may register an interface it owns

The firewall capability SHALL let a module register a network interface it owns on the firewall host, by interface name, and withdraw or enumerate those registrations. A registered interface is a declared interface and SHALL therefore never classify as `alien`.

This completes the set of things a module can tell the firewall about itself: `exposeService` registers a forward, `registerTrustedSource` registers a subnet, and this registers a device. Without it, a module that creates an interface — the `wireguard` module and `wg0` is the motivating case — would have its own tunnel classified as unaccounted-for and shut down by the next converge.

Registration SHALL be **by interface name**, not by subnet. This does not contradict the rule that firewall *trust* is expressed by subnet and never by interface: trust is a statement about who may reach what, for which a subnet is the portable form; ownership is a statement about a device, whose stable identity is its name. A tunnel's address may not exist when it is registered, and may change afterwards.

`registeredBy` SHALL be stamped by the framework, never supplied by the provider, so a registration cannot be attributed to the wrong module.

#### Scenario: A module registers its own interface

- **WHEN** a module registers an interface by name during `on_install`
- **THEN** subsequent converges SHALL classify that interface as `owned`, naming the module
- **AND** it SHALL NOT be disabled under enforcement

#### Scenario: Withdrawal on uninstall

- **WHEN** a module withdraws its registration
- **THEN** the interface SHALL no longer classify as `owned`
- **AND** the withdrawal SHALL take effect on the very next converge, without a reload

#### Scenario: Registration is idempotent

- **WHEN** the same interface is registered twice
- **THEN** the result SHALL be one registration

#### Scenario: A registered interface that does not exist on the box

- **WHEN** a registered interface is absent from the firewall's interface table
- **THEN** the converge SHALL report a warning naming it
- **AND** SHALL NOT refuse, because the module that creates the interface may not have run yet

### Requirement: Interface-ownership registration is optional, and a silent no-op is prohibited

The registration methods SHALL be optional on the firewall capability. A provider that cannot control interfaces on its host SHALL leave them undefined, and consumers SHALL be able to detect support before relying on it.

A provider that cannot support registration MUST NOT accept a registration and discard it. The consequence here is more severe than for a discarded trusted source: a discarded interface registration means celilo shuts down the registering module's own interface, with no error at the point of failure.

A consumer that requires registration and finds it unsupported SHALL fail loudly, naming the provider and the interface.

#### Scenario: Provider without interface control

- **WHEN** a firewall provider drives an appliance it cannot configure interfaces on
- **THEN** it SHALL leave the registration methods undefined
- **AND** a support check SHALL report false

#### Scenario: A consumer requiring an unsupported registration

- **WHEN** a module needs to register an interface against a provider that does not support it
- **THEN** the call SHALL fail, naming the provider and the interface
- **AND** it SHALL NOT report success

### Requirement: The owned-interface registry is read fresh at converge time

The converge SHALL read the owned-interface registrations from the live store each time it renders, never from a snapshot taken when the capability was constructed.

A snapshot is taken before any hook runs, so a hook that withdraws a registration and then converges would have the stale snapshot restore it: the set could grow but never shrink. That defect has already shipped once, in the trusted-source path — a module's `on_uninstall` withdrew its source, logged success, and the reach was re-rendered from the load-time snapshot anyway.

#### Scenario: Register and converge in one hook run

- **WHEN** a hook registers an interface and then triggers a converge
- **THEN** the rendered classification SHALL include the registration made moments earlier

#### Scenario: Withdraw and converge in one hook run

- **WHEN** a hook withdraws a registration and then triggers a converge
- **THEN** the interface SHALL NOT classify as `owned`
- **AND** no earlier snapshot SHALL reinstate it

## MODIFIED Requirements

### Requirement: Expose request and result contract

`exposeService()` SHALL accept the internal IP to expose, the ports (individual
values or ranges), an optional protocol (default TCP), and a human-readable
description. It SHALL return the public IP the service is reachable at and the NAT
IP on the firewall's own network.

The capability SHALL also provide `unexposeService()` to remove a previously
exposed service and `listExposedServices()` to enumerate services currently
exposed through a firewall.

The returned `externalIp` SHALL be an address the service is genuinely reachable at from the intended origin. It SHALL NEVER be a carrier-grade-NAT address (RFC 6598): a firewall whose only edge is carrier NAT cannot receive inbound connections at that address, and returning it causes callers — the DNS registrar above all — to publish an address nothing can reach, with no in-fleet check able to detect it.

A firewall with no external edge and no upstream firewall SHALL fail the call, naming the reason, rather than returning an address that will not work.

#### Scenario: Exposed result carries the reachable address

- **WHEN** `exposeService()` completes successfully
- **THEN** it SHALL return the public `externalIp` at which the service is
  reachable, so the caller can register that address in DNS

#### Scenario: Direct external edge

- **WHEN** the firewall holds exactly one publicly routable interface
- **THEN** `exposeService()` SHALL return that address as `externalIp`

#### Scenario: Only a carrier-grade-NAT edge

- **WHEN** the firewall's only internet-facing interface holds an RFC 6598 address and no upstream firewall is available
- **THEN** `exposeService()` SHALL fail, naming carrier-grade NAT as the reason
- **AND** SHALL NOT return the carrier-NAT address

#### Scenario: Upstream delegation

- **WHEN** the firewall has no external edge but an upstream firewall does
- **THEN** the exposure SHALL be delegated upstream and the upstream's external IP returned
