## Status

**0% done (0/12 implementation tasks).** Archive candidate: **NO** — not started.

The VMID pool is still **global**: `allocateVMID` scans a single cluster-wide pool
starting at 2100 against the `vmid_reservations`/`ip_allocations` tables
(`apps/celilo/src/ipam/allocator.ts:97`). None of the per-service artifacts exist:
- no `apps/celilo/src/services/proxmox-client.ts`, no `vmid-pool-manager.ts`;
- no `vmid_allocations` table and no `vmid_range_start/end` on `container_services`
  (`apps/celilo/src/db/schema.ts`);
- `service add proxmox` never prompts for a VMID range (`apps/celilo/src/cli/commands/service-add-proxmox.ts`);
- no `service vmid-pool` CLI command or completion.

## 1. Schema

- [ ] 1.1 Add `vmid_range_start` / `vmid_range_end` to `container_services` — not found in `apps/celilo/src/db/schema.ts`.
- [ ] 1.2 Create normalized `vmid_allocations` table — not found.
- [ ] 1.3 Remove the global VMID pool storage — not done; global pool (`vmid_reservations` + `allocateVMID`) still present and in use (`apps/celilo/src/ipam/allocator.ts:97`).

## 2. Proxmox client

- [ ] 2.1 `src/services/proxmox-client.ts`: `authenticate()`, `listContainers()`, `getUsedVmids()` — file does not exist. (Note: `apps/celilo/src/api-clients/proxmox.ts` has related helpers — `ProxmoxClient`, `findFreeTemplateVmid` — but not the per-service `getUsedVmids`/`listContainers` API this task specifies.)
- [ ] 2.2 Unit tests with mocked Proxmox API responses — not found (for this new client).

## 3. Pool manager

- [ ] 3.1 `src/services/vmid-pool-manager.ts`: `initializeFromProxmox`, `allocateVmid`, `releaseVmid`, `syncReserved` — file does not exist.
- [ ] 3.2 Unit tests: allocation skips reserved; exhaustion returns null; sync updates reserved — not found.

## 4. service add (Proxmox)

- [ ] 4.1 Prompt for VMID range (default 200-299, visible placeholder) — not found in `apps/celilo/src/cli/commands/service-add-proxmox.ts`.
- [ ] 4.2 Validate credentials, query Proxmox, mark in-range existing VMIDs reserved, init pool (FuelGauge) — not found.

## 5. Allocation integration

- [ ] 5.1 `InfrastructureVariableResolver`: find zone's service, allocate next free VMID, write module_config atomically with the allocation row — not done; resolver reads a pre-allocated `vmid` module_config (`apps/celilo/src/services/infrastructure-variable-resolver.ts:131`) sourced from the global `allocateVMID`.
- [ ] 5.2 Error immediately on pool exhaustion (no auto-expand) — not found (per-service pool doesn't exist).

## 6. Pool-management CLI

- [ ] 6.1 `service vmid-pool status <service>` — not found.
- [ ] 6.2 `service vmid-pool sync <service>` (manual only) — not found.
- [ ] 6.3 Add both to completion; `bun run test:completion` — not found (no `vmid-pool` in `apps/celilo/src/cli/completion.ts`).

## 7. Verify

- [ ] 7.1 `bun test && bun run test:integration` — (manual/runtime — not verified here).
- [ ] 7.2 Integration: service add discovers pre-existing containers as reserved; generate allocates first free VMID — not found (feature unbuilt).
