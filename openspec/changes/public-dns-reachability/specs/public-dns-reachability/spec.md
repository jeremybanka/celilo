## ADDED Requirements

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

### Requirement: An apex-owning module's position on `www` is recorded

A module that claims an apex domain SHALL have a recorded position on
`www.<apex>` — either that the fleet claims and serves it, or that it explicitly
does not. Absence of a position SHALL be reported as a finding rather than left
implicit.

Where the registrar's API cannot create the record (for example a DDNS-only
provider, which can update an existing record but not add one), the finding SHALL
state the manual step required rather than failing a deploy.

#### Scenario: An unclaimed www is reported, not silently ignored

- **WHEN** the fleet serves an apex domain and `www.<apex>` is not owned by the fleet
- **THEN** the check SHALL report it, naming what `www` currently resolves to
- **AND** the report SHALL state the remediation, including any manual registrar step

#### Scenario: A disclaimed www is not reported

- **WHEN** a module has recorded that it does not claim `www` for its apex
- **THEN** no finding SHALL be raised for that hostname
</content>
