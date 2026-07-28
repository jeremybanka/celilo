## ADDED Requirements

### Requirement: Control-plane trust follows the deployed management server

Firewall trusted sources SHALL be the network on which the `celilo-mgmt` module is deployed. Celilo SHALL NOT assume the control plane occupies any particular zone.

#### Scenario: Management server on the internal network

- **WHEN** `celilo-mgmt` is deployed on the internal network
- **THEN** the trusted source SHALL be the internal subnet
- **AND** the rendered ruleset SHALL be unchanged from a deployment that hardcoded it

#### Scenario: Management server on the management zone

- **WHEN** `celilo-mgmt` is deployed in `secure-mgmt`
- **THEN** the trusted source SHALL be the `secure-mgmt` subnet

#### Scenario: Trust remains an independent input

- **WHEN** an operator sets trusted sources explicitly
- **THEN** that value SHALL be honoured rather than recomputed from the zone taxonomy

### Requirement: The control-plane network resolves internal names

The internal resolver's view set SHALL include the control-plane network, so queries from the management server resolve to an address reachable from it.

#### Scenario: Management server queries a fronted hostname

- **WHEN** the management server queries the internal resolver for a fronted hostname
- **THEN** it SHALL receive an in-zone address
- **AND** it SHALL NOT receive the public address that would require hairpinning

### Requirement: An unrecognized control-plane network is reported

A management server on a network matching no configured subnet SHALL be surfaced as a diagnosable condition naming both consequences: public-DNS fallback and absent firewall trust. It SHALL NOT degrade silently.

#### Scenario: Management network matches nothing

- **WHEN** the management server's address falls outside every configured subnet
- **THEN** celilo SHALL report the unrecognized network and the remedy

#### Scenario: Recognized network is silent

- **WHEN** the management server's network is configured
- **THEN** no such condition SHALL be reported
