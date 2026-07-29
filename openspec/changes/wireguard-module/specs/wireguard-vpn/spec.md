## ADDED Requirements

### Requirement: The admin VPN is a celilo module

The admin WireGuard tunnel SHALL be owned by a celilo module. Its interface,
listen port, peers, and client subnet SHALL be module configuration, not
hand-maintained state on the firewall host.

The module SHALL declare the tunnel it manages explicitly. A host may run more
than one WireGuard interface serving unrelated purposes (an inbound admin tunnel
and an outbound upstream tunnel), and these SHALL NOT be inferred or guessed.

#### Scenario: Tunnel configuration is module-owned

- **WHEN** an operator changes the VPN's peers, listen port, or client subnet
- **THEN** the change SHALL be made through module configuration and applied by
  deploying the module
- **AND** the deployed tunnel SHALL match that configuration

#### Scenario: A second interface is left alone

- **WHEN** the host runs another WireGuard interface the module does not declare
- **THEN** the module SHALL NOT modify or remove it

### Requirement: VPN reach survives a firewall converge

The rules granting the VPN's clients reach into managed zones SHALL be produced by
the firewall's rendered ruleset, so that a converge re-emits them rather than
removing them.

A converge SHALL NOT leave the admin VPN without the reach the module registered.

#### Scenario: Reach is re-emitted after a converge

- **WHEN** any module triggers a firewall converge
- **THEN** the rendered ruleset SHALL permit the VPN client subnet to reach each
  managed zone
- **AND** the reach SHALL be present without any external process re-adding it

#### Scenario: No keeper process is required

- **WHEN** no out-of-band process is maintaining firewall rules
- **THEN** VPN reach SHALL still hold across repeated converges

### Requirement: Adoption does not sever the tunnel

Bringing an existing hand-built tunnel under module ownership SHALL adopt the
running configuration rather than replacing it, because the tunnel is the
operator's recovery path and may be the channel the change is applied over.

#### Scenario: Existing tunnel is adopted in place

- **WHEN** the module is deployed to a host already running the tunnel it declares
- **AND** the module's configuration matches the running state
- **THEN** the existing keys, peers, and interface SHALL be retained
- **AND** established sessions SHALL NOT be dropped

#### Scenario: Reach is verified before the workaround is removed

- **WHEN** an operator intends to remove an out-of-band rule-keeping process
- **THEN** celilo SHALL make it possible to confirm from the rendered ruleset that
  the VPN reach is present, before that process is removed

### Requirement: The VPN's network is known to celilo

The VPN client subnet SHALL be recorded such that other subsystems can reason
about it, rather than each subsystem learning of the VPN independently.

#### Scenario: One declaration serves multiple subsystems

- **WHEN** the VPN client subnet is configured
- **THEN** subsystems that segment behaviour by network — firewall trust and
  internal DNS views among them — SHALL be able to consume that same value

#### Scenario: An unmanaged VPN is reported, not silently ignored

- **WHEN** firewall rules grant reach to a network celilo does not recognise
- **THEN** celilo SHALL be able to report that as an actionable gap rather than
  removing the reach without explanation
