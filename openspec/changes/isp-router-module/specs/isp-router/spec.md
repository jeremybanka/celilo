## ADDED Requirements

### Requirement: isp-router capability provider

The `greenwave` module SHALL provide an `isp-router` capability that manages the ISP
router over its REST API. The capability SHALL expose `get_public_ip()`,
`add_port_forward(opts)`, and `list_port_forwards()`. All router interaction SHALL use
the REST API (authenticate for a session cookie, read/write configuration objects, log
out) and SHALL NOT use SSH. The module SHALL be config-only — it stores credentials and
provides capabilities and SHALL NOT provision infrastructure via Terraform, because the
router already exists.

#### Scenario: Report the WAN public IP

- **WHEN** a consumer hook calls `get_public_ip()`
- **THEN** the capability SHALL query the router's WAN interface and return the ISP-assigned public IP

#### Scenario: Create a requested port forward

- **WHEN** a consumer calls `add_port_forward` with external/internal port, protocol, and target
- **THEN** the capability SHALL create the rule on the router via the REST API
- **AND** SHALL always log out of the router session, including on error

### Requirement: Router operations run on the management system

Port-forward creation and DNS registration SHALL execute as TypeScript hooks on the
management system — the only host with a network path to the router — and SHALL NOT be
implemented as Ansible tasks on the deployed container, which cannot route to the router.

#### Scenario: Caddy requests ingress during deploy

- **WHEN** Caddy is deployed and needs inbound ports 80/443
- **THEN** the `isp-router` capability hook on the management system SHALL create the port forwards and return the public IP for the caller to register in DNS

### Requirement: Port-forward conflict detection

Before applying port forwards, the module SHALL validate that no two managed rules share
the same external-port + protocol, and SHALL warn about existing router rules it does not
manage. User-configured port forwards stored in module config SHALL be applied on deploy
alongside capability-requested forwards under the same validation.

#### Scenario: Duplicate external port rejected

- **WHEN** a user-configured forward and a capability-requested forward claim the same external port and protocol
- **THEN** the module SHALL reject the set with a clear conflict error and SHALL NOT apply a partial configuration
