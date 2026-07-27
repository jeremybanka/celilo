## Why

VMIDs are scoped to an individual Proxmox server/cluster, but celilo's VMID pool is
currently **global**. This caused a real conflict: the operator created a container with
VMID 200 on Proxmox before celilo allocated it, and a later module deploy collided. A
global pool also can't represent multiple Proxmox services in different zones, and never
accounts for containers that already exist on the server.

This change moves VMID allocation to a **per-Proxmox-service** pool that is seeded from
the server's actual state, so celilo never hands out a VMID that already exists.

## What Changes

- Each Proxmox service owns a VMID pool: `range_start`, `range_end`, plus celilo-`allocated`
  and pre-existing-`reserved` VMIDs. A single Proxmox service represents a **cluster with a
  shared VMID namespace** (operator's decision).
- `service add` (Proxmox) prompts for a VMID range (default 200-299), connects to Proxmox,
  queries existing containers/VMs, and marks in-range VMIDs as reserved before initializing
  the pool. Credentials are validated before the service is saved; a FuelGauge covers the
  discovery step.
- Allocation during `module generate` draws the next free VMID (skipping allocated +
  reserved) from the target zone's service pool, atomically with the module_config write.
  Pool exhaustion SHALL **error immediately** (operator's decision — no auto-expand).
- New pool-management commands: `service vmid-pool status <service>`,
  `service vmid-pool sync <service>` (re-scan Proxmox, update reserved). Sync is **manual
  only** — never auto-run on every deploy (reuse `service verify` where natural).
- Storage uses a normalized `vmid_allocations` table keyed by service (operator preferred
  this over a JSON blob for auditability).
- Scope is **Proxmox only** — Digital Ocean services have no VMID pool. **No migration** of
  the old global pool is needed (no production users / no data anyone cares about).

## Capabilities

### New Capabilities

- `vmid-pool`: per-Proxmox-service VMID allocation seeded from the server's live state,
  replacing the global VMID pool.

### Modified Capabilities

<!-- none: global VMID pool is internal state being replaced, not a spec-tracked capability -->

## Impact

- DB: new `vmid_allocations` table (service_id, vmid, status allocated|reserved, module_id,
  allocated_at); `vmid_range_start`/`vmid_range_end` on `container_services`.
- New `apps/celilo/src/services/proxmox-client.ts` (authenticate, listContainers, getUsedVmids)
  and `vmid-pool-manager.ts` (initializeFromProxmox, allocateVmid, releaseVmid, syncReserved).
- `service add` Proxmox flow; `InfrastructureVariableResolver` allocation path; removal of
  the global VMID pool code and its tests.
- New CLI: `service vmid-pool status|sync` (+ tab completion).
