# Module Systems Addressing

## Purpose

A module relates to **0..N deployed systems**, each with its own name, hostname,
and IPv4 address — not a single implicit `(hostname, target_ip)` pair. Deployed
systems are runtime state produced by deploying, kept distinct from a module's
declared config. An API-only registrar has zero systems; a multi-host app can
declare several. Everything downstream (DNS, firewall, inventory, events,
terraform) iterates the collection, so no layer silently assumes one host.

## Requirements

### Requirement: Deployed systems are state, separate from config

A module's generated `<Module>Config` type SHALL cover declared variables only.
The systems a module deployed onto SHALL be a separate typed surface the framework
injects into the hook context as `ctx.systems: DeployedSystem[]` (0..N). There
SHALL be no `ctx.system` singular convenience — hooks always work with the array,
keeping the 0/1/N reality visible at every call site. `target_ip` SHALL NOT exist
in `module_configs`, in `<Module>Config`, or in any manifest.

#### Scenario: Hooks read addresses from the systems array

- **WHEN** a hook needs a deployed system's address
- **THEN** it SHALL read it from `ctx.systems[…].ipv4_address`, not from a
  `config.target_ip` field

#### Scenario: A registrar module has zero systems

- **WHEN** an API-only registrar module (no host) is queried for its systems
- **THEN** the result SHALL be an empty collection, not a null single system

### Requirement: DeployedSystem shape

A `DeployedSystem` SHALL carry: a `name` (the stable authoring-time handle, unique
within the module), a `hostname`, an `ipv4_address` (CIDR-stripped), a `zone`
(one of `internal`/`dmz`/`app`/`secure`/`secure-mgmt`/`external`), and an `infrastructure`
descriptor of `type` `machine` or `container_service` with the relevant
`machineId` (machine deploys), `serviceId` (container-service deploys, FK to the
configured provider), and `vmid` (proxmox containers only). It SHALL NOT carry a
`role` discriminator (hostname/name already key it) nor a `cidr` (derived from
`ipv4_address` plus the zone's configured prefix length).

#### Scenario: CIDR is derived, not stored

- **WHEN** a CIDR is needed (e.g. the terraform network block or Ansible inventory)
- **THEN** it SHALL be derived by combining the system's `ipv4_address` with its
  zone's configured prefix length, not read from a stored `cidr` field

### Requirement: module_systems storage keyed by name

Deployed systems SHALL be stored in a `module_systems` table keyed
`(module_id, name)`, with `hostname` as a data field. The scattered deploy-time
write sites SHALL collapse into one `upsertDeployedSystem` path, and reads SHALL go
through `getModuleSystems(moduleId): DeployedSystem[]`.

#### Scenario: One upsert path records every system

- **WHEN** a system is realized during deploy (via IPAM allocation, a machine-pool
  selection, or provider provisioning)
- **THEN** it SHALL be recorded through the single `upsertDeployedSystem` path into
  `module_systems`

### Requirement: `$infra:` selector references deployed systems

Templates and capability data SHALL reference a deployed system's scalar field by
its stable name via `$infra:<name>.<field>` (e.g. `$infra:dns-int.ipv4_address`),
kept distinct from `$self:` (this module's config) and `$system:` (system-wide
config). This scalar selector covers `.yml.tpl` and hook-context paths where one
named system is meant.

For terraform, which iterates the whole collection, generation SHALL inject the
systems as a terraform local (`local.systems`) and the template SHALL `for_each`
over it. Both derive from the same `module_systems` rows.

#### Scenario: Capability data resolves a system field by name

- **WHEN** a manifest exposes `$infra:<name>.ipv4_address` in its capability data
- **THEN** it SHALL resolve to that named system's address from `module_systems`

#### Scenario: Terraform iterates the collection

- **WHEN** terraform is generated for a module's systems
- **THEN** the systems SHALL be injected as a collection the template `for_each`es
  over, rather than a single hardcoded resource

### Requirement: Per-system lifecycle events

`system.created` / `system.destroyed` SHALL be emitted per system, not per module —
a module deploying two systems emits two `system.created` events; a module with no
host emits none. The event name SHALL remain `system.created.${module}` so
existing module-matched subscriptions keep working, and the payload SHALL identify
which system by `hostname` (with its `ipv4_address`). DNS backfill and firewall
exposure SHALL iterate `getModuleSystems()` rather than taking a single IP.

#### Scenario: Two systems emit two events

- **WHEN** a module deploys two systems
- **THEN** two `system.created` events SHALL fire, each naming its own hostname and
  address, and DNS SHALL register two records

### Requirement: `requires.systems` declares a module's systems

`requires.machine` (singular) SHALL be replaced by `requires.systems`, a list
where each entry declares one system with a `name` (the stable per-system key,
unique within the module) and a `resources` spec (cpu, memory, disk, zone). The
nested key is `resources`, not `machine`, because a system may be realized as a
container or a machine. A single-system module declares one entry; each entry
allocates its own vmid/IP (container) or selects its own machine/host, and the
system's `hostname` derives from `name`.

#### Scenario: A multi-system module declares each system

- **WHEN** a module needs an app host and a db host
- **THEN** its manifest SHALL declare two `requires.systems` entries, each with its
  own `name` and `resources` (including its `zone`), and each SHALL be allocated
  independently
