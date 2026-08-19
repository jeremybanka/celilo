## ADDED Requirements

### Requirement: Split-horizon DNS is declared, and drift from the declaration is reported

wellspring SHALL accept an optional `splitHorizon` declaration in its existing
configuration file naming a nameserver, the domains that nameserver serves, and
the search domains that should be configured. When the declaration is absent,
wellspring SHALL behave exactly as it does without this feature.

When the declaration is present, wellspring SHALL compare it against the machine's
actual `/etc/resolver` entries and configured search domains, and SHALL report each
kind of divergence as a distinct finding, because each has a distinct fix.

#### Scenario: A declared domain has no resolver file

- **WHEN** a domain is declared and `/etc/resolver/<domain>` does not exist
- **THEN** wellspring SHALL report a `warn` finding naming that domain
- **AND** the finding SHALL offer writing the file as its remediation

#### Scenario: A resolver file names a different nameserver

- **WHEN** `/etc/resolver/<domain>` exists for a declared domain but names a
  nameserver other than the declared one
- **THEN** wellspring SHALL report a `warn` finding naming both the declared and
  the actual nameserver

#### Scenario: A resolver file exists for an undeclared domain

- **WHEN** `/etc/resolver/<domain>` exists for a domain that is not declared
- **THEN** wellspring SHALL report an `info` finding, NOT a `warn`
- **AND** the finding SHALL offer both declaring and removing it

#### Scenario: No declaration means no drift findings

- **WHEN** the configuration contains no `splitHorizon` block
- **THEN** wellspring SHALL report no drift findings at all

### Requirement: wellspring never changes resolver configuration without confirmation

wellspring SHALL NOT write `/etc/resolver` entries, remove them, or change search
domains except as a remediation the operator has explicitly confirmed. Automatic
enforcement of the declared state SHALL NOT be implemented.

Every such remediation SHALL record its inverse in the undo ledger before it runs,
in the same manner as existing mutating actions.

#### Scenario: Drift is reported and not acted on

- **WHEN** wellspring detects any divergence from the declaration
- **THEN** it SHALL report the divergence as a finding
- **AND** SHALL NOT modify `/etc/resolver` or any search domain as part of that run

#### Scenario: A confirmed remediation records its inverse first

- **WHEN** the operator confirms a resolver remediation
- **THEN** wellspring SHALL record the inverse action in the undo ledger before
  performing the change

#### Scenario: A tunnel imposing a resolver is named as the cause

- **WHEN** a declared search domain is absent because a `wg-quick` tunnel is
  re-applying its own configuration
- **THEN** the finding SHALL name the tunnel as the cause rather than offering a
  write that the tunnel would immediately undo

### Requirement: The privileged helper accepts no path or file content

The verbs that manage resolver overrides SHALL accept only a domain and address
literals. The helper SHALL compose the file path and the file body itself, from a
fixed directory prefix and the validated domain.

Domain validation SHALL be an allow-list match against a strict hostname pattern.
Validation by rejecting known-bad characters SHALL NOT be used.

#### Scenario: A traversal attempt is rejected by the validator

- **WHEN** a resolver verb is invoked with a domain containing a path separator,
  a parent-directory reference, a leading dot, or a null byte
- **THEN** the helper SHALL reject the request at validation
- **AND** SHALL NOT compose or write any path

#### Scenario: A non-address nameserver is rejected

- **WHEN** a resolver verb is invoked with a nameserver that is not an address
  literal
- **THEN** the helper SHALL reject the request at validation

#### Scenario: File content cannot be supplied by the caller

- **WHEN** any resolver verb is invoked
- **THEN** the file body SHALL be composed by the helper from validated arguments
- **AND** no caller-supplied string SHALL be written to disk verbatim
