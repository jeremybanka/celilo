## 1. Schema

- [ ] 1.1 Add `vmid_range_start` / `vmid_range_end` to `container_services` (default 200 / 299)
- [ ] 1.2 Create normalized `vmid_allocations` table (service_id, vmid, status allocated|reserved, module_id nullable, allocated_at; UNIQUE(service_id, vmid))
- [ ] 1.3 Remove the global VMID pool storage (no migration needed — no users)

## 2. Proxmox client

- [ ] 2.1 `src/services/proxmox-client.ts`: `authenticate()`, `listContainers()` (LXC/VM), `getUsedVmids()`
- [ ] 2.2 Unit tests with mocked Proxmox API responses

## 3. Pool manager

- [ ] 3.1 `src/services/vmid-pool-manager.ts`: `initializeFromProxmox`, `allocateVmid` (skip allocated+reserved), `releaseVmid`, `syncReserved`
- [ ] 3.2 Unit tests: allocation skips reserved; exhaustion returns null; sync updates reserved

## 4. service add (Proxmox)

- [ ] 4.1 Prompt for VMID range (default 200-299, visible placeholder)
- [ ] 4.2 Validate credentials, query Proxmox, mark in-range existing VMIDs reserved, initialize pool (FuelGauge over discovery)

## 5. Allocation integration

- [ ] 5.1 Update `InfrastructureVariableResolver`: find zone's service, allocate next free VMID, write module_config atomically with the allocation row
- [ ] 5.2 Error immediately with "No VMIDs available in pool for service X" on exhaustion (no auto-expand)

## 6. Pool-management CLI

- [ ] 6.1 `service vmid-pool status <service>` (range, available, allocated w/ module, reserved)
- [ ] 6.2 `service vmid-pool sync <service>` — re-scan Proxmox, update reserved (manual only, not on deploy)
- [ ] 6.3 Add both to completion; `bun run test:completion`

## 7. Verify

- [ ] 7.1 `bun test && bun run test:integration`
- [ ] 7.2 Integration: service add discovers pre-existing containers as reserved; generate allocates first free VMID
