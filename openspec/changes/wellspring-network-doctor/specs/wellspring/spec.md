## ADDED Requirements

### Requirement: Findings form a ladder, and ancestors suppress descendants

Every finding SHALL be attributed to a rung in a fixed network topology:
`link → address → gateway → overlay → resolver → resolution → transit →
captive → app → fleet`. A rung is an ancestor of every rung above it.

When a finding is failing at rung *N*, findings at rungs above *N* that depend on
it SHALL be suppressed. Suppressed findings SHALL still be evaluated where cheap,
SHALL still be listed, and SHALL identify the finding that suppressed them — so
the full blast radius stays visible — but SHALL NOT be presented as things to
act on.

Finding keys SHALL follow the grammar `<source>:<target>[/check:<name>]`, and
SHALL be derived from the rung and check, never operator-supplied.

#### Scenario: A failing lower rung suppresses everything above it

- **GIVEN** the default gateway is unreachable at every probe depth
- **WHEN** wellspring runs
- **THEN** the gateway finding SHALL be presented as the thing to fix
- **AND** resolution, transit, and app findings SHALL be marked suppressed
- **AND** each suppressed finding SHALL name the gateway finding as its suppressor

#### Scenario: Unrelated rungs are not suppressed

- **GIVEN** a failing finding on the overlay rung
- **WHEN** a finding is raised on the link rung
- **THEN** the link finding SHALL NOT be suppressed, because link is an ancestor
  of overlay and not a descendant

#### Scenario: Findings are keyed stably

- **WHEN** the same defect is detected on two consecutive runs
- **THEN** both runs SHALL produce the same finding key

### Requirement: Reachability is probed at three depths

Any reachability assertion SHALL be evaluated at up to three depths: L3
(ICMP echo), L4 (transport connect on the relevant port), and L7 (an exchange in
the target's own protocol). The verdict SHALL be derived from the combination,
and the disagreement between depths SHALL be reported as the diagnosis.

**No rung SHALL conclude reachability from ICMP alone**, in either direction. An
ICMP failure accompanied by L4 and L7 success SHALL be reported as a filtered-
ICMP observation and SHALL NOT be a fault.

#### Scenario: ICMP is filtered but the service works

- **GIVEN** a target that drops ICMP echo
- **WHEN** L4 connect and the L7 protocol exchange both succeed
- **THEN** the finding SHALL report the target as healthy
- **AND** SHALL note that ICMP is filtered
- **AND** SHALL NOT raise a fault

#### Scenario: The host answers but the service does not

- **GIVEN** a target that replies to ICMP and accepts a transport connection
- **WHEN** the L7 protocol exchange fails or returns an unusable answer
- **THEN** the finding SHALL report the service as misconfigured, not unreachable
- **AND** SHALL record which depth was the first to fail

#### Scenario: A filtered port is distinguished from a dead host

- **GIVEN** a target that replies to ICMP
- **WHEN** the transport connect fails
- **THEN** the finding SHALL report the port as filtered rather than the host as
  down

### Requirement: Configured DNS is reconciled against what DHCP offered

wellspring SHALL compare the resolvers configured on each network service against
the resolvers the DHCP lease offered for that service, and SHALL raise a finding
when they diverge.

This check SHALL be stateless: it SHALL NOT require any prior observation, since
its purpose is to surface an override whose origin has been forgotten.

#### Scenario: A manual override shadows the DHCP offer

- **GIVEN** a network service whose DHCP lease offers a set of resolvers
- **WHEN** the service is configured with a resolver not in that set
- **THEN** a finding SHALL report the divergence
- **AND** SHALL state both the configured value and the offered value
- **AND** SHALL offer reverting to the DHCP-supplied resolvers as a remediation

#### Scenario: No override present

- **WHEN** a service's configured resolvers match the DHCP offer, or the service
  is set to use DHCP
- **THEN** no divergence finding SHALL be raised

### Requirement: Resolver precedence is reported

Where more than one resolver is active, wellspring SHALL report which resolver
will actually answer a given query, including resolvers supplied by an overlay,
their scoping domains, and their precedence relative to the host's configured
resolvers.

A resolver that outranks the host's configured resolver SHALL be surfaced
explicitly, because the effective resolver is not discoverable from the host's
own configuration.

#### Scenario: An overlay resolver outranks the configured resolver

- **GIVEN** an overlay is connected and supplies a resolver
- **WHEN** that resolver's precedence outranks the host's configured resolver
- **THEN** the finding SHALL name the overlay-supplied resolver as effective
- **AND** SHALL state the configured resolver it displaces
- **AND** SHALL state the domains for which the displacement applies

### Requirement: A resolver is verified by its answers, not its reachability

Every resolver in the effective set SHALL be probed at L7 by querying a name it
is expected to answer for. A resolver SHALL NOT be reported as healthy on the
basis of ICMP or transport reachability.

Where a resolver is scoped to specific domains, it SHALL be queried for a name
within that scope, and an empty or error response SHALL be a fault.

#### Scenario: A scoped resolver returns nothing for its own domain

- **GIVEN** a resolver scoped to a domain
- **WHEN** a query for a name in that domain returns an empty answer
- **THEN** a finding SHALL report the resolver as misconfigured
- **AND** SHALL distinguish this from the resolver being unreachable

#### Scenario: Response codes are distinguished

- **WHEN** a resolver returns `NXDOMAIN`, `SERVFAIL`, `REFUSED`, or an empty
  `NOERROR`
- **THEN** the finding SHALL report which of these occurred, since they imply
  different faults

### Requirement: Overlay state is reported from independent sources

When an overlay (VPN) is connected, wellspring SHALL report its state from
sources that can disagree — the routes it has installed, the identity of the path
traffic actually egresses by, and the tunnel's handshake age and byte counters
where available — and SHALL name the disagreement rather than resolving it
silently.

wellspring SHALL NOT report an overlay as healthy on the basis of interface or
connection state alone.

#### Scenario: Route table claims a full tunnel

- **WHEN** an overlay has installed a default route
- **THEN** the finding SHALL report the overlay as claiming all traffic
- **AND** SHALL state whether an egress probe corroborates that claim

#### Scenario: Egress cannot distinguish tunneled from untunneled

- **GIVEN** an overlay terminating on the same carrier the host already uses
- **WHEN** the egress identity is the same through the tunnel and bound to the
  physical interface
- **THEN** the finding SHALL report the result as indeterminate
- **AND** SHALL NOT report the overlay as either carrying or not carrying traffic

#### Scenario: A connected tunnel with a stale handshake

- **GIVEN** an overlay reported as connected with its routes installed
- **WHEN** the tunnel's last handshake is older than the handshake interval
- **THEN** a finding SHALL report the tunnel as not passing traffic despite
  appearing up

### Requirement: Tunnels that cannot be inspected are reported as a blind spot

When a connected tunnel's handshake age and transfer counters are unavailable
because the tunnel is managed outside the command-line tooling, wellspring SHALL
raise a finding identifying the missing signals, and SHALL continue using the
evidence that remains.

The absence of these signals SHALL NOT be reported as tunnel health, and SHALL
NOT be silently omitted.

#### Scenario: A GUI-managed tunnel is connected

- **GIVEN** a connected tunnel with no command-line-visible configuration
- **WHEN** wellspring evaluates the overlay rung
- **THEN** a finding SHALL report that handshake age and byte counters are
  unavailable for that tunnel
- **AND** SHALL offer migrating the tunnel to command-line management as its
  remediation
- **AND** the overlay rung SHALL still report the routes the tunnel has installed

### Requirement: Underlay and overlay paths are probed independently

Transit checks SHALL be run both over the default path and bound to the physical
interface, so that a carrier fault is distinguishable from an overlay fault.

#### Scenario: The overlay is down but the carrier is fine

- **GIVEN** an overlay holding the default route
- **WHEN** transit over the default path fails and transit bound to the physical
  interface succeeds
- **THEN** the finding SHALL attribute the fault to the overlay, not the carrier

#### Scenario: The carrier is down

- **WHEN** transit fails over both the default path and the physical interface
- **THEN** the finding SHALL attribute the fault to the carrier or upstream
- **AND** overlay findings SHALL be suppressed by the lower rung

### Requirement: Fleet health is read from celilo and never written back

The fleet rung SHALL derive its findings from celilo's own alerts, retrieved over
the existing remote API and cached locally. It SHALL NOT re-derive fleet health
by probing fleet endpoints directly.

wellspring SHALL NOT write to celilo. It SHALL NOT emit alerts into celilo, SHALL
NOT register as a celilo monitor, and SHALL NOT modify any celilo state. The
data flow is one-directional.

#### Scenario: Fleet alerts are firing and local rungs are green

- **GIVEN** every rung below the fleet rung passes
- **WHEN** cached celilo alerts report failures
- **THEN** the report SHALL attribute the problem to the fleet rather than the
  host

#### Scenario: celilo is unreachable

- **WHEN** celilo cannot be reached to refresh alerts
- **THEN** the fleet rung SHALL report as unknown with the age of the cached data
- **AND** SHALL NOT fail the run
- **AND** the lower failing rung SHALL be presented as the thing to fix

#### Scenario: No write path exists

- **WHEN** any wellspring finding is raised
- **THEN** no request SHALL be made that alters celilo state

### Requirement: wellspring runs without network access

wellspring SHALL start, run every rung, and produce a report with no network
connectivity and no reachable celilo. It SHALL have no runtime dependency on
package installation, on a celilo database, or on `@celilo/*` packages, and SHALL
be distributed as a self-contained binary.

Data that originates elsewhere SHALL be cached locally when reachable and read
from cache otherwise. A stale cache SHALL be reported with its age and SHALL NOT
be an error.

#### Scenario: Every interface is down

- **WHEN** wellspring runs with no network interface carrying a link
- **THEN** it SHALL complete and report the link rung as the failing rung
- **AND** SHALL NOT hang, and SHALL NOT fail to start

#### Scenario: Probes are bounded

- **WHEN** a probe target does not respond
- **THEN** that probe SHALL time out within its own bound
- **AND** SHALL NOT delay the completion of the run beyond the total run budget

### Requirement: Privileged actions run through a root-owned helper

Remediations requiring privilege SHALL be executed by a helper installed at a
fixed path, owned by root, and not writable by group or other. The `sudoers`
entry SHALL name only that helper path, with no argument wildcards.

The helper SHALL expose a closed set of verbs, SHALL validate every argument
against both a strict pattern and live system state, and SHALL NOT invoke a
shell. Packet-filter rules SHALL be exposed read-only; rule mutation SHALL NOT be
a verb.

wellspring SHALL verify the helper's ownership and mode before each privileged
invocation, and SHALL refuse to use a helper that does not satisfy them.

Actions requiring no privilege SHALL NOT be routed through the helper.

#### Scenario: The helper is user-writable

- **WHEN** the helper's ownership or mode would permit the invoking user to
  modify it
- **THEN** wellspring SHALL refuse to invoke it
- **AND** SHALL report the condition as a security fault rather than a warning

#### Scenario: An argument fails validation

- **WHEN** the helper is invoked with an argument that does not match its verb's
  pattern, or that names a service or tunnel not present on the system
- **THEN** the helper SHALL exit non-zero without performing any action

#### Scenario: Packet-filter mutation is not available

- **WHEN** a remediation would require changing packet-filter rules
- **THEN** the remediation SHALL be presented as a command for the operator to
  run
- **AND** SHALL NOT be executable through the helper

#### Scenario: Installation validates the sudoers file

- **WHEN** the helper and its `sudoers` entry are installed
- **THEN** the entry SHALL be validated before being placed
- **AND** installation SHALL abort without modifying `sudoers` state if
  validation fails

### Requirement: Every action records its inverse

Before performing any mutation, wellspring SHALL record the prior state and the
invocation that restores it. The record SHALL persist across runs, and the
operator SHALL be able to reverse the most recent action.

#### Scenario: A remediation is reversed

- **GIVEN** a remediation has changed a setting
- **WHEN** the operator reverses it
- **THEN** the setting SHALL return to the value recorded before the change

#### Scenario: A mutation whose inverse cannot be captured

- **WHEN** the prior state of a setting cannot be read before changing it
- **THEN** the action SHALL NOT be offered as a one-keypress remediation
- **AND** SHALL be presented as a command for the operator to run

### Requirement: Findings are available as machine-readable output

wellspring SHALL emit its complete findings — including rung, key, severity,
suppression state and suppressor, probe depths and their results, and remediation
— as structured JSON. The report, the interactive view, and any external consumer
SHALL derive from the same evaluation.

#### Scenario: Structured output matches the rendered report

- **WHEN** wellspring is run for structured output and for the rendered report
  against the same state
- **THEN** both SHALL contain the same findings, suppression relationships, and
  verdict
