## ADDED Requirements

### Requirement: Self-hosted registry as primary target

A self-hosted npm registry SHALL be deployable as a celilo module and SHALL act as the
operator's primary publish target. Public npmjs SHALL be an upstream the node forwards to under
policy, not a direct developer-machine publish target. `install.sh` SHALL remain npmjs-bound
for cold-start bootstrap only.

#### Scenario: Publish goes to the node first

- **WHEN** an operator publishes a release with a self-hosted registry configured
- **THEN** the publish SHALL target the node, and any upstream forwarding SHALL happen from the
  node under policy rather than from the developer machine

#### Scenario: Cold-start stays on npmjs

- **WHEN** a brand-new machine bootstraps via `install.sh`
- **THEN** it SHALL fetch from npmjs directly, since the node may not yet be deployed

### Requirement: Self-defending mirror

The node SHALL pass-through-cache upstream packages, scan served content against
supply-chain-attack feeds on a schedule, and on a match SHALL quarantine the package and notify
the operator. A quarantined package SHALL fail loud on request and SHALL NOT be silently served
or routed around.

#### Scenario: Served compromise is caught

- **WHEN** the scheduled scan matches a served `<pkg>@<version>` against a known compromise
- **THEN** the node SHALL quarantine it and notify the operator

### Requirement: Peer-to-peer trust chaining

The node SHALL support chaining to a peer cache node via an `upstream` list ahead of npmjs, and
SHALL re-validate `sha512` integrity at every hop so a compromised intermediate cannot swap
bytes undetected. Trust SHALL carry one hop only — a downstream peer SHALL NOT inherit the
operator's upstream credentials.

#### Scenario: Integrity re-validated through the chain

- **WHEN** a package is pulled through a peer node before npmjs
- **THEN** each hop SHALL re-validate the `sha512` integrity hash and reject a mismatch

#### Scenario: Trust does not transit

- **WHEN** a peer trusts this operator's node and pulls through it
- **THEN** the peer SHALL NOT receive this operator's upstream tokens

### Requirement: Publish events flow on the build bus

The node SHALL emit publish events (`publish.npm.*`) onto the celilo event bus when it accepts
a publish, and downstream consumer modules SHALL be able to subscribe, verify against the new
version, and file a verification signal that can inform promote/forward timing.

#### Scenario: Downstream consumer verifies a new publish

- **WHEN** the node accepts a publish and emits a `publish.npm.*` event
- **THEN** a subscribed consumer module SHALL be able to install the new version, run its
  checks, and file a `verify.passed` / `verify.failed` signal
