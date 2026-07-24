## ADDED Requirements

### Requirement: Module generate auto-configures infrastructure values

`module generate` SHALL populate a module's infrastructure configuration from existing
primitives when the values are not already set: hostname and zone from the well-known
registry, `resources.vm` defaults from the manifest, and zone network config
(gateway / vlan / subnet / bridge) derived from `network.<zone>.*` system config. A
user-set value SHALL take precedence over the auto-derived value.

#### Scenario: Standard module generates with no manual infra config

- **WHEN** a user runs `module generate` on a module that provides a well-known capability and declares `resources.vm` defaults
- **THEN** Celilo SHALL assign hostname and zone from the registry, apply the VM defaults, and derive gateway / vlan / subnet from the zone's `network.<zone>.*` config
- **AND** the module SHALL be ready to deploy without any `module config set` for infrastructure values

#### Scenario: User override wins over auto-derivation

- **WHEN** a user has set `gateway` explicitly before generate
- **THEN** generate SHALL keep the user value and SHALL NOT overwrite it with the zone-derived gateway

### Requirement: IPAM allocation at generate is transactional

When a manifest declares IPAM-sourced variables (`$system.ipam.vmid`,
`$system.ipam.<zone>.ip`), `module generate` SHALL allocate all requested resources as a
single transaction. If any allocation fails, Celilo SHALL roll back every allocation
made in that generate run and fail the command. Allocation SHALL occur at generate, not
at import, so an abandoned import leaks no VMID or IP.

#### Scenario: Partial allocation failure rolls back

- **WHEN** VMID allocation succeeds but the zone subnet has no free IP
- **THEN** Celilo SHALL release the allocated VMID
- **AND** SHALL fail generation with an error naming the exhausted subnet

#### Scenario: Allocation released on module removal

- **WHEN** a module with IPAM allocations is removed
- **THEN** Celilo SHALL deallocate its VMID and container IP

### Requirement: VMID reservations protect manually-managed VMs

Celilo SHALL support reserving VMIDs so that IPAM allocation never assigns a VMID in use
by a manually-managed VM. Reservations SHALL be manageable via CLI.

#### Scenario: Reserved VMID is skipped during allocation

- **WHEN** a VMID is reserved via `celilo ipam vmid reserve`
- **THEN** subsequent IPAM VMID allocation SHALL skip that VMID and assign the next free one
