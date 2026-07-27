## ADDED Requirements

### Requirement: Per-run random internal /24, seeded and logged

At network build the e2e harness SHALL pick a random RFC1918 /24 for the `internal`
placement zone, avoiding the public-sim ranges and the `dmz`/`app`/`secure` ranges. The
chosen base SHALL be seeded via injected arguments and logged, so a failing run is
reproducible.

#### Scenario: A run picks and logs a random base

- **WHEN** the harness builds the network for a run
- **THEN** it SHALL select a random RFC1918 /24 for `internal` that does not collide with the
  public-sim or segmented-zone ranges
- **AND** it SHALL log the chosen base so the run can be reproduced

#### Scenario: Reproducible from the seed

- **WHEN** a run fails and the operator re-runs with the logged base injected
- **THEN** the harness SHALL use exactly that base rather than picking a new random one

### Requirement: All internal addresses derived from the base

The docker internal network CIDR, every internal container IP, the zone gateway, and celilo's
`network.internal.subnet` SHALL all be derived from the same random base for a run. No
`192.168.0.x` (or other fixed-range) literal SHALL determine an internal address.

#### Scenario: Internal IPs match the random base

- **WHEN** the harness generates the compose topology and seeds celilo config for a run
- **THEN** the docker internal network, each internal `ipv4_address`, the gateway, and
  celilo's `network.internal.subnet` SHALL all fall within the run's random /24
- **AND** internal machine IPs SHALL match `network.internal.subnet` so zone inference succeeds

### Requirement: Tests reference internal hosts without literals

Tests SHALL reference internal hosts through an IP-helper API rather than embedding fixed-range
IP literals, so a randomized base does not break any test.

#### Scenario: Helper resolves a host for the current run

- **WHEN** a test needs the address of an internal host (e.g. `fw-main`)
- **THEN** it SHALL obtain it from the harness IP-helper (e.g. `net.internalIp('fw-main')`)
- **AND** the resolved address SHALL fall within the run's random internal /24
