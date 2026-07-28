## ADDED Requirements

### Requirement: Permitted egress is translated egress

A firewall that renders a FORWARD rule permitting a zone to reach its egress interface SHALL also render the source translation that makes the returning traffic routable. Permission and translation are emitted together or not at all.

This holds whether the firewall owns an external edge or hands off to an upstream one. A downstream firewall MUST NOT assume the upstream translates on its behalf: an upstream that has no route to the zone subnets silently blackholes the replies.

#### Scenario: Downstream firewall with no external edge

- **WHEN** the ruleset is rendered with no external interface but an egress interface
- **THEN** it SHALL contain a POSTROUTING rule translating the zone subnets out that egress interface
- **AND** the zones SHALL reach the internet through the upstream router

#### Scenario: Leaf firewall with its own external edge

- **WHEN** the ruleset is rendered with an external interface
- **THEN** it SHALL contain the egress translation on that interface
- **AND** it SHALL NOT emit a second, conflicting translation for the same traffic

#### Scenario: Egress permitted without translation is rejected

- **WHEN** a rendered ruleset would permit a zone to egress but contains no translation covering that zone
- **THEN** the render SHALL be reported as incomplete rather than applied

### Requirement: A converge accounts for what it removes

Applying a rendered ruleset SHALL be preceded by a comparison against the live ruleset. Every rule the apply would remove MUST be attributable to a registry change. A removal the converge cannot explain SHALL block the apply.

The renderer replaces the entire table, so an omission is indistinguishable from a deliberate deletion at apply time. The diff is what makes them distinguishable.

#### Scenario: Unattributable removal blocks the apply

- **WHEN** the rendered ruleset omits a rule that exists live, and no registry change accounts for it
- **THEN** the converge SHALL refuse to apply
- **AND** SHALL name the rules it would have removed

#### Scenario: Attributable removal proceeds

- **WHEN** a module's forward is unregistered and the rendered set consequently omits its rules
- **THEN** the converge SHALL apply, because the removal follows from the registry change

#### Scenario: Operator override

- **WHEN** an operator explicitly authorizes a converge that removes unattributable rules
- **THEN** the converge SHALL apply and SHALL record which rules were removed

### Requirement: A converge preserves control-plane reachability

A rendered ruleset SHALL NOT be applied if it would leave celilo's control plane unable to reach the zones it manages. celilo drives every deploy over SSH from the management server; a ruleset that severs that path disables the mechanism needed to repair it.

#### Scenario: Control plane would be cut off

- **WHEN** the rendered set contains no rule permitting the control-plane network to reach a managed zone
- **THEN** the converge SHALL refuse to apply and SHALL report the unreachable zones

#### Scenario: Control-plane network is unknown

- **WHEN** the control-plane network cannot be determined
- **THEN** the converge SHALL report that explicitly rather than rendering a set that omits it

### Requirement: Convergence failures surface at the firewall

A converge that refuses, or that applies a set lacking egress translation or control-plane reachability, SHALL report the condition at the point of convergence — naming the firewall, the missing property, and the affected subnets.

A silent incomplete converge surfaces later as an unrelated-looking failure. In the incident that motivated this change, a missing egress translation first appeared as a DDNS registration timeout during an unrelated module's install hook.

#### Scenario: A previewed converge reports the same findings

- **WHEN** a converge is rendered in dry-run mode
- **THEN** it SHALL report the same completeness findings it would report on apply
- **AND** SHALL NOT require the operator to read the rendered rules to notice a missing property

#### Scenario: Refusal is legible

- **WHEN** a converge refuses
- **THEN** the message SHALL state which property failed and which rules or subnets were involved
- **AND** SHALL NOT require reading the live iptables state to interpret
