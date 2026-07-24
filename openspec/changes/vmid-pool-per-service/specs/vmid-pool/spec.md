## ADDED Requirements

### Requirement: Per-Proxmox-service VMID pool

Each Proxmox service SHALL own its own VMID pool defined by a `range_start`/`range_end`
and tracking celilo-`allocated` VMIDs and pre-existing `reserved` VMIDs. A single Proxmox
service SHALL represent a cluster with a shared VMID namespace. Digital Ocean and other
non-Proxmox services SHALL NOT have a VMID pool. The global VMID pool SHALL be removed.

#### Scenario: Two Proxmox services allocate independently

- **WHEN** two Proxmox services exist with overlapping ranges
- **THEN** each SHALL allocate from its own pool without colliding with the other

### Requirement: Pool seeded from live Proxmox state on service add

When a Proxmox service is added, celilo SHALL prompt for a VMID range (default 200-299),
validate the credentials, query the server for existing containers/VMs, and mark every
in-range existing VMID as `reserved` before the pool is usable. Credential validation
SHALL succeed before the service is persisted.

#### Scenario: Pre-existing containers reserved at add time

- **WHEN** a Proxmox service is added and the server already has containers with VMIDs 200, 201, 202 in range
- **THEN** those VMIDs SHALL be recorded as `reserved` and SHALL NOT be available for allocation

### Requirement: Allocation skips reserved and errors on exhaustion

During `module generate`, celilo SHALL allocate the next free VMID (one that is neither
`allocated` nor `reserved`) from the target zone's Proxmox-service pool, recording the
allocation atomically with the module config write. When no free VMID remains in the
range, allocation SHALL fail immediately with a clear error and SHALL NOT auto-expand the
range.

#### Scenario: Allocation avoids reserved VMIDs

- **WHEN** a pool has 200 and 201 reserved and none allocated
- **THEN** allocation SHALL return 202

#### Scenario: Exhausted pool errors

- **WHEN** every VMID in a service's range is allocated or reserved
- **THEN** allocation SHALL raise an error naming the service and SHALL NOT allocate

### Requirement: Manual pool synchronization

celilo SHALL provide `service vmid-pool status <service>` to display the pool state and
`service vmid-pool sync <service>` to re-scan Proxmox and update the `reserved` set.
Synchronization SHALL be operator-initiated only and SHALL NOT run automatically on every
module deploy.

#### Scenario: Sync reflects current Proxmox state

- **WHEN** the operator runs `service vmid-pool sync` after containers were added and removed on Proxmox
- **THEN** the reserved set SHALL be updated to match the server's current in-range VMIDs, preserving celilo's own allocations
