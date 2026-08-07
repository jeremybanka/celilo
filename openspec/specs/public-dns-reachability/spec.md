# Public DNS Reachability

## Purpose

What celilo guarantees about the records it publishes: that a served hostname
resolves publicly to an address the internet can reach, that this is verified
from a vantage point OUTSIDE the fleet, and that missing evidence is louder than
absent evidence.

celilo publishes public DNS records and, before this capability, never looked at
them again from where they matter. Every check it had — caddy's `dig`, the
site modules' internal HTTP probes, `machines_reachable` — runs inside the
fleet, behind a split-horizon resolver that deliberately answers with an address
reachable in-zone. Each is correct for its own purpose and none of them can fail
for the reason that matters. In celilo#626 five public names, including the apt
repo and the module registry, resolved to an address that answered nothing for
nine days while every one of those checks reported healthy.

The capability covers three things: the off-fleet check itself, the rule that
absence of evidence is counted rather than read as success, and the treatment of
`www.<domain>` and `<domain>` as a single name pair.

## Requirements

### Requirement: Public reachability is evidenced from outside the fleet

A hostname the fleet serves publicly SHALL be verified from a vantage point that
does not use the fleet's own DNS resolvers. The internal split-horizon view
deliberately answers with an address that is reachable in-zone; that answer is
correct for its purpose and is NOT evidence about what the public internet sees.

A check that resolves a public hostname using the fleet's configured resolver
SHALL NOT be presented as a check of public reachability. Such a check SHALL
either name an off-fleet resolver explicitly or SHALL NOT claim to verify DNS.

#### Scenario: In-fleet resolution is not evidence

- **WHEN** a health check or monitor resolves a served hostname on a system inside the fleet using the fleet resolver
- **THEN** its result SHALL NOT be reported as public reachability
- **AND** an in-fleet HTTP 200 SHALL NOT be the only evidence that a site is reachable

#### Scenario: Public records are compared against the fleet's current ingress

- **WHEN** the public-reachability check runs
- **THEN** it SHALL resolve every hostname in the DNS registration ledger via an off-fleet resolver
- **AND** SHALL report any hostname whose public A record does not match the address the fleet is currently reachable at

#### Scenario: A stale public record is a finding

- **WHEN** a served hostname's public A record points at an address the fleet no longer holds
- **THEN** the check SHALL produce a finding naming that hostname, the published address, and the expected address

### Requirement: Missing evidence is louder than absent evidence

A probe that could not run SHALL NOT be recorded as a pass. When an external
prober is itself unreachable the result is *undetermined*, which is information
about the prober and not about the site — so a single undetermined result SHALL
NOT raise an alert about the site.

Undetermined results SHALL nevertheless be counted. After a configured number of
consecutive undetermined results for the same subject, the inability to obtain
evidence SHALL itself become a finding.

#### Scenario: One prober outage stays quiet

- **WHEN** an external prober is unreachable for a single check run
- **THEN** no finding SHALL be raised about the site being probed

#### Scenario: Sustained inability to verify is reported

- **WHEN** consecutive check runs are undetermined for the same subject beyond the configured threshold
- **THEN** a finding SHALL be raised stating that public reachability cannot currently be verified
- **AND** it SHALL be distinguishable from a finding that the site is unreachable

### Requirement: An apex and its `www` name are claimed together

`www.<domain>` and `<domain>` SHALL be treated as one name pair. A module MAY
declare either form; the fleet SHALL claim the other as its **companion**.
Declaring an apex SHALL remain legal — the invariant is that the two names never
disagree, not that one spelling is forbidden.

The two names SHALL NOT be treated identically on failure:

- The name the module **declared** SHALL fail loudly if it cannot be published.
  A deploy SHALL NOT report success for a declared name that was never published.
- The **companion** SHALL be best effort. Failure to claim it SHALL NOT fail the
  deploy.

Best effort SHALL NOT mean silent. A companion that could not be claimed SHALL
become a finding naming what it currently resolves to and the remediation
required, including any manual registrar step where the provider's API can update
an existing record but not create one.

#### Scenario: Declaring an apex claims www

- **WHEN** a module declares `example.org` and the fleet publishes it
- **THEN** the fleet SHALL also attempt to claim `www.example.org`

#### Scenario: Declaring www claims the apex

- **WHEN** a module declares `www.example.org` and the fleet publishes it
- **THEN** the fleet SHALL also attempt to claim `example.org`

#### Scenario: The declared name cannot be published

- **WHEN** the name a module declared cannot be published
- **THEN** the deploy SHALL fail

#### Scenario: The companion cannot be claimed

- **WHEN** the companion name cannot be claimed
- **THEN** the deploy SHALL proceed
- **AND** a finding SHALL be raised naming the companion, what it resolves to, and the remediation
- **AND** the finding SHALL NOT be limited to deploy-time output, since the gap outlives the deploy
</content>
