## ADDED Requirements

### Requirement: Modules can register a trusted source

The firewall capability SHALL offer a way for a consuming module to register a
network as a trusted source — a subnet permitted to reach every managed zone — and
to withdraw and enumerate those registrations.

This is distinct from exposing a service. Exposing a service publishes one
destination on specific ports; a trusted source is an origin permitted to initiate
into the segmented tiers. Neither expresses the other: today's capability offers
only port forwards, so infrastructure whose need is reach rather than exposure —
an admin VPN being the motivating case — has no way to register it, and its rules
are removed by any converge because nothing owns them.

Registration SHALL be by subnet rather than by network interface, so that trust is
expressed the same way as every other zone relationship celilo models.

Registrations SHALL be idempotent and SHALL be enumerable, because granting reach
to every tier is a significant privilege and an operator must be able to see who
holds it.

#### Scenario: A registered source reaches the zones

- **WHEN** a module registers its subnet as a trusted source
- **THEN** the rendered ruleset SHALL permit that subnet to reach each managed zone

#### Scenario: Registration survives an unrelated converge

- **WHEN** another module triggers a converge after the registration
- **THEN** the rendered ruleset SHALL still permit that subnet to reach the zones

#### Scenario: Withdrawal removes the reach

- **WHEN** a module withdraws its trusted-source registration
- **THEN** subsequent rendered rulesets SHALL NOT permit that subnet to reach the
  zones by virtue of that registration

#### Scenario: Trusted sources are visible

- **WHEN** an operator asks which networks are trusted
- **THEN** celilo SHALL report the registered sources and what registered each

### Requirement: Trusted-source registration is optional for providers, and its absence is explicit

Trusted-source registration SHALL be optional for a firewall provider to
implement. Providers differ in what they can control: a provider that renders its
own ruleset can grant zone-wide reach, while a provider driving a consumer router
through a vendor interface cannot.

A provider that does not implement it SHALL be distinguishable from one that does,
before a consumer relies on it.

A consumer requiring the capability and finding it unavailable SHALL fail, naming
the provider and the reach that could not be granted. It SHALL NOT proceed as
though the registration succeeded.

Providers SHALL NOT satisfy this requirement with a silent no-op. Accepting a
registration and doing nothing is prohibited: it produces infrastructure that
believes it has reach it does not have, with no error at the point of failure.

#### Scenario: Unsupported provider is detectable in advance

- **WHEN** a module intends to register a trusted source
- **THEN** it SHALL be able to determine whether the active provider supports it
  before attempting the registration

#### Scenario: Requiring an unsupported provider fails loudly

- **WHEN** a module requires trusted-source registration
- **AND** the active firewall provider does not implement it
- **THEN** the operation SHALL fail with an error naming the provider and the
  subnet whose reach could not be granted
- **AND** the module SHALL NOT report success

#### Scenario: Silent acceptance is prohibited

- **WHEN** a provider does not implement trusted-source registration
- **THEN** it SHALL NOT accept a registration and discard it

## MODIFIED Requirements

### Requirement: Trusted sources are composed, not derived from a single origin

The set of subnets permitted to reach every managed zone SHALL be composed from
the control-plane network celilo derives, the sources modules register, and any
explicit operator override.

Previously this set was computed solely from where `celilo-mgmt` is deployed,
which left no way for any other network to hold that trust. Infrastructure needing
zone-wide reach therefore had no representation in the registry, and a converge —
correctly rebuilding the ruleset from what it knew — removed rules that nothing
had claimed.

When nothing is registered and no override is set, the composed result SHALL equal
the derived control-plane subnet alone, so that a deployment without such
infrastructure renders exactly as before.

#### Scenario: Composed from multiple sources

- **WHEN** a module has registered a trusted source
- **AND** celilo has derived the control-plane network
- **THEN** the rendered ruleset SHALL permit both to reach the managed zones

#### Scenario: No contributors is a no-op

- **WHEN** no module has registered a trusted source and no override is configured
- **THEN** the rendered ruleset SHALL be unchanged from deriving the control-plane
  subnet alone

#### Scenario: Operator override is honoured

- **WHEN** an operator explicitly configures the trusted sources
- **THEN** that configuration SHALL take effect, and SHALL be reportable as an
  override rather than appearing indistinguishable from a derived value
