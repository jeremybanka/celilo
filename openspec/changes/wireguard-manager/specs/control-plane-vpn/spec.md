## ADDED Requirements

### Requirement: A VPN terminator provides `control_plane_vpn`

A module that terminates the control-plane VPN SHALL be able to provide a
`control_plane_vpn` capability, through which another module registers and revokes
clients.

Registration SHALL be by PUBLIC KEY and address. A private key SHALL NOT appear in
any request, response, log, or stored value.

The capability SHALL expose the facts a client configuration needs and cannot
derive: the tunnel endpoint, the server's public key, and the address pool a
consumer may allocate from.

#### Scenario: A consumer registers a client

- **WHEN** a consuming module calls `registerClient` with a public key, an address,
  and a label
- **THEN** the provider SHALL validate the request and record the client
- **AND** the client SHALL appear in the tunnel's rendered configuration at the
  next deploy

#### Scenario: Registration is idempotent on the public key

- **WHEN** `registerClient` is called twice with the same public key and address
- **THEN** the second call SHALL NOT create a second registration

#### Scenario: Revoking an unknown client is not an error

- **WHEN** `revokeClient` is called with a public key that is not registered
- **THEN** the call SHALL report that nothing was revoked
- **AND** SHALL NOT throw

### Requirement: The provider stores registrations in its own configuration

Registrations SHALL be stored by the providing module in its own module
configuration, under a key distinct from the operator's declared peers. celilo
SHALL NOT hold a table specific to this capability.

The stored record SHALL hold only what cannot be re-derived: the public key, the
address, a human label, and a creation time. It SHALL NOT hold the tunnel endpoint,
the server's public key, connection state, or any private key.

The provider's copy is a PROJECTION of the consumer's list, not the authoritative
record of who holds a device.

#### Scenario: Registrations are visible to the operator

- **WHEN** an operator inspects the providing module's configuration
- **THEN** the registered clients SHALL be readable there, separately from the
  peers the operator declared

#### Scenario: Registrations survive the consumer being paused

- **WHEN** the module that registered a client is paused
- **THEN** the registration SHALL remain
- **AND** the tunnel SHALL continue to serve that client

#### Scenario: Registrations survive the consumer being removed

- **WHEN** the module that registered a client is removed
- **THEN** the registration SHALL remain, visible and removable by the operator

#### Scenario: Revocation cannot reach an operator-declared peer

- **WHEN** `revokeClient` is called with the public key of a peer the operator
  declared
- **THEN** that peer SHALL NOT be removed

### Requirement: Addresses are static, allocated by the consumer from a reserved pool

Each client's tunnel address SHALL be fixed at registration and SHALL NOT be
assigned dynamically at connection time, because the protocol routes by a static
key-to-address map held by the server.

The provider SHALL declare a client address pool that is a strict subset of the
client subnet. The consumer SHALL allocate each client's address from that pool.
The provider SHALL NOT allocate addresses, and celilo's IPAM SHALL NOT be used —
it allocates for placement zones and keys its records on a VMID that a VPN client
does not have.

#### Scenario: An operator-declared peer inside the pool is refused

- **WHEN** an operator declares a peer whose address falls inside the client pool
- **THEN** configuration validation SHALL fail naming the peer and the pool
- **AND** the module SHALL NOT deploy

#### Scenario: An address outside the pool is rejected at registration

- **WHEN** a consumer registers a client with an address outside the declared pool
- **THEN** `registerClient` SHALL throw naming the address and the pool

#### Scenario: A duplicate address is rejected at registration

- **WHEN** a consumer registers a client with an address already registered
- **THEN** `registerClient` SHALL throw
- **AND** the existing registration SHALL be unchanged

### Requirement: The rendered peer set is a union, closed-world

The tunnel's rendered peer set SHALL be the union of the operator's declared peers
and the provider's registered clients, both read at render time.

A peer present on the host and in neither source SHALL be reported as drift and
SHALL NOT be preserved.

#### Scenario: A registered client reaches the rendered configuration

- **WHEN** a client is registered and the tunnel module is deployed
- **THEN** the rendered configuration SHALL contain that client's public key and
  address

#### Scenario: A revoked client leaves the rendered configuration

- **WHEN** a registered client is revoked and the tunnel module is deployed
- **THEN** the rendered configuration SHALL NOT contain that client
- **AND** this SHALL hold when the revoked client was the last one registered

#### Scenario: An unaccounted-for peer is drift

- **WHEN** the host's configuration contains a peer that is neither declared nor
  registered
- **THEN** it SHALL be reported
- **AND** SHALL NOT be carried into the next render
