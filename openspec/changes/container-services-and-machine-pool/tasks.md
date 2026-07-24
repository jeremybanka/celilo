## Status

**~84% done (13/16 tasks; 1 partial: §3.3).** Archive candidate: **NO** — the
`migrate-proxmox-config` command (§1.1, §4.4) and auto-selection of
multi-module-per-machine co-location (§3.3) are unbuilt.

Key facts:
- Zone-requirement enforcement is real and runs at BOTH import and generate:
  `apps/celilo/src/services/zone-policy.ts`, `apps/celilo/src/capabilities/well-known.ts`,
  called at `apps/celilo/src/module/import.ts:143` and `apps/celilo/src/templates/generator.ts:626`.
- Machine-pool capacity filtering is real: `apps/celilo/src/services/infrastructure-selector.ts:54`.
- `system init` no longer prompts for Proxmox; Proxmox config already lives entirely
  in `container_services` (no `system_config.proxmox.*` fields remain) — so the
  migration source §1 targets is already gone.

**Capabilities touched:** `infrastructure-selection`

## 1. Proxmox config migration out of system_config

<!-- Dropped as obsolete: `celilo migrate-proxmox-config` — there are no `system_config.proxmox.*`
     fields left to migrate from (they were removed; Proxmox lives in `container_services`), so
     the migration command has nothing to do. -->

- [x] 1.2 Remove Proxmox prompts from `system init`; guide to `service add proxmox` — done: `system init` only points users to `celilo service add proxmox` (`apps/celilo/src/cli/commands/system-init.ts:123,278`), no Proxmox prompts.
- [x] 1.3 During selection, read from `container_services` — DONE (superseded): all Proxmox config/creds flow from `container_services` per service (`apps/celilo/src/services/terraform-env.ts:56`, `apps/celilo/src/services/infrastructure-selector.ts:145`). No deprecation warning exists because there is no legacy `system_config.proxmox.*` read path left to warn about.
- [x] 1.4 Retire the `system_config.proxmox.*` fields — DONE (superseded): no `proxmox` keys in `system-config.ts`; Proxmox lives in `container_services`. (Phase 0 project, no data to migrate.)

## 2. Zone-requirement enforcement

- [x] 2.1 Well-known capability → required-zone table — done: `ZONE_REQUIREMENTS` (`apps/celilo/src/services/zone-policy.ts:22`) and `WELL_KNOWN_CAPABILITIES[*].required_zone/zone_enforced` (`apps/celilo/src/capabilities/well-known.ts:31`). (Note: current enforced entries are `public_web`→`dmz`, `dns_internal`→`dmz`, `auth`/`database`→`secure`; the proposal's `dns_external`→`external` example is not an entry — `dns_registrar` is `zone_enforced:false`.)
- [x] 2.2 Enforce at `module import` and `module generate` — done: `validateZoneRequirements` called at import (`apps/celilo/src/module/import.ts:143`) and generate (`apps/celilo/src/templates/generator.ts:626`).
- [x] 2.3 Actionable error on zone mismatch — done: message names capability, required zone, and the module's declared zone (`apps/celilo/src/services/zone-policy.ts:59`, `apps/celilo/src/capabilities/well-known.ts:224`).
- [x] 2.4 Modules without well-known capabilities free to pick any zone — done: enforcement only fires for `isWellKnown` + `zone_enforced` capabilities; `getZoneRequirement` returns null otherwise (`apps/celilo/src/services/zone-policy.ts:40`).

## 3. Capacity-aware machine-pool selection

- [x] 3.1 Compute remaining CPU/memory/disk per machine from already-assigned modules — done: `getModuleResourcesOnMachine` + remaining calc in `machineHasCapacity` (`apps/celilo/src/services/infrastructure-selector.ts:54`).
- [x] 3.2 Filter out machines that can't fit `requires.system` — done: `machineHasCapacity` gate, with per-shortfall rejection reasons (`apps/celilo/src/services/infrastructure-selector.ts:204`).
- [ ] 3.3 Support multiple modules assigned to one machine — PARTIAL. The data model supports it (`assignedModuleIds` array + `getModuleResourcesOnMachine` sums across modules, `apps/celilo/src/services/machine-pool.ts:395,435`), but auto-selection REJECTS any machine already assigned to a different module (`infrastructure-selector.ts:177`, `machine-pool.ts:186`), so co-location can't be picked automatically.
- [x] 3.4 Actionable no-infrastructure error guiding to `service add` / `machine add` — done: `buildInfrastructureErrorMessage` (`apps/celilo/src/services/infrastructure-selector.ts:83`).

## 4. Testing

- [x] 4.1 Unit: prefers service, falls back to machine pool, throws when neither fits — done: `apps/celilo/src/services/infrastructure-selector.test.ts:54,112,155`.
- [x] 4.2 Unit: machine capacity filter rejects an over-allocated machine — done: `infrastructure-selector.test.ts:277,319,359` (insufficient CPU/memory/disk).
- [x] 4.3 Unit: zone-requirement rejects mismatch, passes match — done: `apps/celilo/src/services/zone-policy.test.ts:31,37,61`.
- [ ] 4.4 Integration: `migrate-proxmox-config` creates the service row and modules still deploy — not found (blocked on §1.1; command doesn't exist).
