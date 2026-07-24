## 1. VMID reservation system

- [ ] 1.1 Add `vmidReservations` table migration (vmid PK, reason, reservedAt)
- [ ] 1.2 Add VMID reserve/unreserve/list functions to `src/ipam/allocator.ts`; allocation skips reserved VMIDs
- [ ] 1.3 Add `celilo ipam vmid reserve|unreserve|list-reservations` CLI commands + completion

## 2. Generate-time IPAM integration

- [ ] 2.1 In `src/variables/context.ts`, scan manifest variables for `source: $system.ipam.*`
- [ ] 2.2 Transactionally allocate VMID and zone-subnet IPs; on any failure, roll back all allocations and fail generation
- [ ] 2.3 Persist successful allocations as module config; deallocate on `module remove`

## 3. Well-known auto-assignment at generate

- [ ] 3.1 Auto-assign hostname and zone from the well-known registry when not already set
- [ ] 3.2 Enforce zone requirement (fail generation on mismatch); detect hostname conflicts

## 4. VM defaults and zone networking

- [ ] 4.1 Copy `resources.vm` manifest defaults into module config when not user-set
- [ ] 4.2 Auto-derive gateway / vlan / subnet / bridge from `network.<zone>.*` when not user-set (skip `external`)

## 5. CLI ergonomics

- [ ] 5.1 Add `module generate --no-auto-config` and `--zone <zone>` overrides
- [ ] 5.2 Add `module show-config` (incl. auto-derived) and `module show-zone`

## 6. Verify

- [ ] 6.1 `bunx tsc --noEmit` and `bunx biome check src/`
- [ ] 6.2 `bun test && bun run test:integration` — zero-config generate, rollback on IPAM failure, sequential allocation, deallocation on remove
