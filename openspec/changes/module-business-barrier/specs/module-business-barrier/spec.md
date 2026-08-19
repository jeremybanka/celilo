## ADDED Requirements

### Requirement: celilo orchestrates modules and does not know what they do

celilo core SHALL hold cross-module bookkeeping and SHALL NOT model a provider's
own configuration.

A table, service, branch or literal is **legitimately core** when it answers a
question only celilo can answer: who asked for what, who owns it, when it dies,
whether it still exists.

It **belongs to the provider** when it models what the provider would still need
if celilo were not brokering it. The tell is a column, function, branch or literal
that only makes sense once you know the implementation — `websocket`,
`content_hash`, `iptables-save`, `/srv/www/<slug>`, port `9000`.

A record MAY split down that line: the CLAIM is celilo's and the BODY is the
provider's. Splitting SHALL keep the claim in core. Migrating a record wholesale
loses the attribution celilo legitimately owns, which is the mistake that made a
separate consumer-set table necessary once already.

#### Scenario: A provider stores its own domain object

- **WHEN** a provider module needs to record configuration that is meaningful only
  to its own implementation
- **THEN** it SHALL store it in its own module configuration under a key of its own
- **AND** celilo's schema SHALL NOT grow a table for it

#### Scenario: A split record keeps its claim in core

- **WHEN** a record carries both who requested it and provider-specific detail
- **THEN** the requesting module and the owning module SHALL remain recorded in
  core
- **AND** the provider-specific detail SHALL live with the provider

### Requirement: Every core table declares its owner

Every `sqliteTable` in celilo's schema SHALL carry an `@owner` tag in its
docblock, either `@owner celilo` for cross-module bookkeeping or
`@owner capability:<name>` for a table that models one capability's domain. The
capability named SHALL be a real capability name.

The tag lives in the schema rather than in a separate document, because a second
hand-maintained copy of the same rulings is the defect this rule exists to stop.

A new table cannot be added without the author typing the word `capability:` when
it models provider domain — the violation announces itself, in the author's own
hand, before review.

An unparseable table declaration SHALL fail the check rather than be skipped: a
gate must distinguish "nothing to check" from "could not check", because the same
miss that a checker reports as a short count a gate fails OPEN on.

#### Scenario: An untagged table fails

- **WHEN** a new `sqliteTable` is added with no `@owner` tag
- **THEN** the gate SHALL fail and name the table

#### Scenario: A table tagged with an unknown capability fails

- **WHEN** an `@owner capability:<name>` names something that is not a capability
- **THEN** the gate SHALL fail

### Requirement: A ratcheting recurrence gate, not a one-time audit

celilo SHALL carry a test that scans for module business in core against a
checked-in baseline. The baseline MAY shrink freely and MAY only grow with a
justification a reviewer sees.

The gate SHALL fail on shrinkage as well as growth. A baseline that silently keeps
headroom lets the count creep back up later; the ratchet only holds when the
recorded number is the real one.

The gate SHALL ratchet rather than demand the migration land first. A gate that
demanded that would be deleted before the migration arrived, which is how the
pattern regrew the first time — the capability-name branches in the loader grew
from six to seven INSIDE the change whose stated purpose was removing the one
hardcoded capability call from core.

Four scans SHALL run, because the first three do not see every violation shape:

- **A — table owners.** The set of `@owner capability:*` tables equals the
  baseline.
- **B — capability names.** Every known capability name, as a string literal,
  object key, or property access, across core and the shared package every module
  bundles. Property access is not optional: a violation reached through
  `capabilitiesMap.<name>.…` is invisible to the first two forms.
- **C — service filenames.** No new service file named after a capability, scanned
  recursively over the whole services tree rather than a named list of
  subdirectories.
- **D — provider literals.** Provider knowledge that names no capability at all —
  core shelling a provider's binary — is invisible to A, B and C. Seeded only from
  literals someone has seen in a real violation; this is a ratchet, not a
  predictor.

Each scan SHALL carry a sanity assertion that it actually ran, and each seed
literal SHALL be a known-true violation somewhere, so the scan is proven able to
fire.

Comments SHALL NOT count toward a scan and string literals SHALL. A gate that
fires on an edited sentence gets deleted; `capName === '<name>'` is the primary
violation shape.

The definition file a capability's names are SOURCED from, and the gate's own
baseline, SHALL be excluded — they contain every name by construction and are the
definition rather than the debt.

#### Scenario: A new capability-name branch in core fails the gate

- **WHEN** a change adds a `capName === '<capability>'` branch to core
- **THEN** the gate SHALL fail, naming the file and the added occurrence

#### Scenario: Removing a violation without updating the baseline fails

- **WHEN** a change removes a recorded violation and leaves the baseline unchanged
- **THEN** the gate SHALL fail and report the improvement, so the baseline is
  tightened rather than left with headroom

#### Scenario: The gate does not fire on prose

- **WHEN** a comment in core mentions a capability by name
- **THEN** the gate SHALL NOT count it
