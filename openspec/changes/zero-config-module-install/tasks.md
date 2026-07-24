## Status

**~92% of implementation done (11/12 impl tasks; 5.1 NOT-DONE).** Archive candidate: **NO** (1 impl task remains).
Evidence: VMID reservations `apps/celilo/src/ipam/allocator.ts:97-120,297-344`;
transactional generate-time allocation `apps/celilo/src/variables/context.ts:335-404`;
`module generate` has NO `--no-auto-config` / `--zone` override `apps/celilo/src/cli/commands/module-generate.ts`.

**Capabilities touched:** `zero-config-generate`

## 1. VMID reservation system

- [x] 1.1 `vmidReservations` table migration — done: `apps/celilo/src/db/schema.ts:223` (`vmid_reservations`), migration `apps/celilo/drizzle/0000_complex_puma.sql`
- [x] 1.2 reserve/unreserve/list functions; allocation skips reserved — done: `apps/celilo/src/ipam/allocator.ts:297-344` (`reserveVMID`/`unreserveVMID`/`listVMIDReservations`); `allocateVMID` skips reserved `allocator.ts:103-115`
- [x] 1.3 `celilo ipam vmid reserve|unreserve|list-reservations` CLI + completion — done: `apps/celilo/src/cli/index.ts:965-997,2130-2140`; `apps/celilo/src/cli/completion.ts`

## 2. Generate-time IPAM integration

- [x] 2.1 Scan manifest for `source: $system.ipam.*` — DONE (superseded): no `$system.ipam.*` marker scan exists. Allocation is triggered by the module's infrastructure selection (proxmox container_service in a non-external zone) during deployed-system recording. `apps/celilo/src/variables/context.ts:335-404`
- [x] 2.2 Transactionally allocate VMID + zone IPs, roll back all on failure — DONE (superseded): `allocateResources` (VMID+IP together) runs inside `db.transaction` with existing-or-allocate; a throw rolls back the transaction. `context.ts:388-400`, `allocator.ts:52-90`
- [x] 2.3 Persist allocations; deallocate on `module remove` — DONE (superseded): persisted via `upsertDeployedSystem` into `module_systems` (deployed-systems), not `module_configs`; deallocated on remove `apps/celilo/src/cli/commands/module-remove.ts:324` (`deallocateForModule`)

## 3. Well-known auto-assignment at generate

- [x] 3.1 Auto-assign hostname and zone from registry when not set — done: `autoAssignFromWellKnown` `context.ts:61-97,224` (only assigns when not already set)
- [x] 3.2 Enforce zone requirement; detect hostname conflicts — done: enforced at import `apps/celilo/src/module/import.ts:338-357` (zone + capability-uniqueness); generate assumes validation already passed

## 4. VM defaults and zone networking

- [x] 4.1 Copy `resources.vm` defaults into config when not user-set — DONE (superseded): copies `requires.system` cpu/memory/disk → `cores`/`memory`/`disk` config when unset (recorded system size wins for resize propagation). `context.ts:261-324`
- [x] 4.2 Auto-derive gateway/vlan/subnet/bridge from `network.<zone>.*`, skip external — done: `context.ts:576-622` (only when unset; skips `external`)

## 5. CLI ergonomics

- [ ] 5.1 `module generate --no-auto-config` and `--zone <zone>` overrides — NOT-DONE: `module generate` accepts only `--output` (`apps/celilo/src/cli/commands/module-generate.ts:101`); no `--no-auto-config` or `--zone` override anywhere
- [x] 5.2 `module show-config` and `module show-zone` — done: `apps/celilo/src/cli/commands/module-show.ts`; routed `apps/celilo/src/cli/index.ts:1568-1570`, help `index.ts:572-573`, completion `completion.ts:171-172`

## 6. Verify

- [ ] 6.1 `bunx tsc --noEmit` and `bunx biome check src/` — (manual/runtime — not verified here)
- [ ] 6.2 `bun test && bun run test:integration` — zero-config generate, rollback, sequential allocation, deallocation — (manual/runtime — not verified here)
