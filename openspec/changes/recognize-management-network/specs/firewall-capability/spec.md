## ADDED Requirements

### Requirement: Trusted sources are not inferred from a fixed zone

The firewall's trusted-source set SHALL be derived from where the control plane is deployed, not from a hardcoded zone name. A deployment SHALL be able to move its management server between zones without editing the firewall implementation.

#### Scenario: Control plane moves zones

- **WHEN** the management server is deployed on a different network than before
- **AND** the firewall is reconciled
- **THEN** the trusted source SHALL follow it

#### Scenario: No control plane recorded

- **WHEN** no control-plane network can be determined
- **THEN** the rendered ruleset SHALL retain its previous behaviour
- **AND** the condition SHALL be reported rather than silently trusting nothing
