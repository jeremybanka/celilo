## Why

celilo originally hardcoded Proxmox as a required dependency of `system init`, which locked
out anyone without Proxmox, gave no way to use pre-existing hardware (Raspberry Pi, a
manually-provisioned VPS), and could not mix internal Proxmox with an external cloud
provider. The design that removed that assumption introduced two infrastructure primitives —
**container services** (provision containers/VMs on demand via API) and a **machine pool**
(pre-existing hosts you add) — plus a universal selection algorithm that prefers a container
service and falls back to the machine pool.

**Much of this has already shipped:** `celilo service add proxmox` / `service add
digital-ocean`, `celilo machine add`, the container-service and machine-pool stores, and the
prefer-service-then-machine infrastructure selection all exist today. This change scopes to
the **unshipped remainder** of the design:

- The Phase 0→2 migration path that moves Proxmox config out of `system_config` into the
  `container_services` table and removes the legacy fields.
- Zone-requirement enforcement for well-known capabilities (a capability's zone in the
  manifest must match its required zone).
- Multiple modules co-located on one machine with capacity-tracked selection.

**Overlap note:** the manifest host-size field was historically `resources.vm` →
`resources.machine`, and is being renamed to `requires.system` by
`proxmox-capacity-lifecycle` (its Phase 0). This change consumes that canonical name; it
does not re-do the rename. Capacity-aware *Proxmox* placement (headroom, cordon, live
introspection) also lives in `proxmox-capacity-lifecycle` — here the machine-pool capacity
check is the simpler "does this pre-existing host have room" filter.

## What Changes

- **Config migration**: move Proxmox settings from `system_config` into a
  `container_services` row (`celilo migrate-proxmox-config`), stop prompting for Proxmox in
  `system init`, and remove the legacy `system_config.proxmox.*` fields once migrated.
- **Zone-requirement enforcement**: a module that provides a well-known capability
  (`dns_external` → `external`, `public_web` → `dmz`, etc.) SHALL be rejected at import /
  generate if its declared zone does not match the capability's required zone.
- **Capacity-aware machine selection**: when falling back to the machine pool, filter out
  machines that lack remaining CPU/memory/disk after accounting for modules already assigned,
  and support multiple modules per machine.
- Clear, actionable no-infrastructure errors that guide the operator to `celilo service add`
  or `celilo machine add`.

## Capabilities

### New Capabilities

- `infrastructure-selection`: the universal prefer-container-service-then-machine-pool
  selection contract, including zone-requirement enforcement and machine-pool capacity
  filtering.

### Modified Capabilities

<!-- none: the shipped container-service/machine-pool primitives are captured by the new
     infrastructure-selection capability; no existing spec requirement is being changed. -->

## Impact

- `system init` (drop Proxmox prompts) + a `celilo migrate-proxmox-config` migration command.
- DB schema: retire `system_config.proxmox.*` after migration into `container_services`.
- The infrastructure-selection step (machine-pool capacity filter, multi-module-per-machine).
- Manifest / import / generate validation: zone-requirement enforcement for well-known
  capabilities.
- Depends on the `requires.system` manifest name landed by `proxmox-capacity-lifecycle`.
