## ADDED Requirements

### Requirement: Proxmox is the live source of truth

celilo SHALL reconcile an instance's actual node placement and size from the live Proxmox
API on read, and SHALL NOT cache last-known reality in the DB. The DB stores only operator
*intent* (per-instance overrides and node attributes); reality always comes from Proxmox.

#### Scenario: Placement read reflects reality after external move

- **WHEN** an LXC has been moved to a different node outside celilo (e.g. a manual `pct migrate`)
- **THEN** `celilo module status` SHALL report the node Proxmox currently reports
- **AND** SHALL NOT report a stale node recorded in the DB

#### Scenario: Stale reality fields are not consulted

- **WHEN** celilo resolves where an instance lives or how big it is
- **THEN** it SHALL query Proxmox (`cluster/resources`, node status) rather than a cached
  `__infra_target_node` or `module_configs` size row

### Requirement: Capacity-aware placement with headroom

celilo SHALL, before placing or growing an instance, verify the target node has enough free
RAM/CPU/disk using a fit test `requested ≤ free − margin`, where the margin is a per-node
configurable headroom with a global fallback. It SHALL prefer the fitting node with the
most headroom, and SHALL hard-reject an over-commit by default.

#### Scenario: Placement refuses a node without headroom

- **WHEN** a deploy requests more memory than a candidate node has free minus its margin
- **THEN** celilo SHALL NOT place the instance on that node

#### Scenario: No node fits

- **WHEN** no node in the target zone can fit the request within its margin
- **THEN** celilo SHALL fail with an actionable error naming each node's free capacity
- **AND** SHALL offer the machine-pool path (`celilo machine list`)

#### Scenario: Operator overrides the over-commit guard

- **WHEN** the operator passes `--allow-overcommit`
- **THEN** celilo SHALL permit placement that exceeds the fit test

### Requirement: Node cordon blocks new placement

celilo SHALL support cordoning a node so that no new instance is placed on it and nothing
is migrated into it, even if it has headroom on paper. A cordon SHALL NOT block in-place
resize or reboot of instances already on that node.

#### Scenario: Cordoned node excluded from selection

- **WHEN** a node is cordoned and a new deploy runs
- **THEN** celilo SHALL NOT select the cordoned node

#### Scenario: Resize of an existing instance on a cordoned node still allowed

- **WHEN** an instance already on a cordoned node is resized in place
- **THEN** celilo SHALL apply the resize (cordon does not block managing existing load)

### Requirement: In-place resize with a persisted override

celilo SHALL resize a deployed instance in place (never destroy-recreate) and persist the
new size as a per-instance override that survives re-deploy. The manifest `requires.system`
is the default used only at first provision; the resolved size (override → default) SHALL
feed both the terraform system spec and the ansible host_vars from a single resolution.
Disk resize SHALL be grow-only.

#### Scenario: Resize persists and survives re-deploy

- **WHEN** an operator runs `celilo proxmox resize <instance> --memory N` and later re-deploys
- **THEN** the instance SHALL keep size N
- **AND** the re-deploy SHALL NOT revert to the manifest default nor plan a destructive replace

#### Scenario: Disk shrink refused

- **WHEN** a resize requests a disk smaller than the current disk
- **THEN** celilo SHALL refuse the operation

#### Scenario: Terraform and ansible agree on size

- **WHEN** an override sets memory to N
- **THEN** both the generated terraform spec and the ansible host_vars SHALL use N

### Requirement: Node migration relocates an instance

celilo SHALL move an LXC to another node (operator-named `--to <node>` or capacity-chosen
`--auto`), capacity-checking and refusing a cordoned target first, confirming the accepted
brief downtime unless `--yes`, and persisting the new node to the override reconciled
against Proxmox.

#### Scenario: Capacity-checked migration

- **WHEN** an operator migrates an instance to a target node that lacks headroom
- **THEN** celilo SHALL refuse the migration

#### Scenario: Recorded node matches Proxmox after migration

- **WHEN** a migration completes
- **THEN** the node celilo reports SHALL match what Proxmox reports for that instance
