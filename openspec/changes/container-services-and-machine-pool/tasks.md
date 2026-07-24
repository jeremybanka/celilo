## 1. Proxmox config migration out of system_config

- [ ] 1.1 Add `celilo migrate-proxmox-config` to move `system_config.proxmox.*` into a `container_services` row
- [ ] 1.2 Remove Proxmox prompts from `celilo system init`; add guidance to run `celilo service add proxmox`
- [ ] 1.3 During selection, read from `container_services`; log a deprecation warning if legacy `system_config.proxmox.*` is still consulted
- [ ] 1.4 Retire the `system_config.proxmox.*` fields from the schema and DB once migration exists

## 2. Zone-requirement enforcement

- [ ] 2.1 Define the well-known capability → required-zone table (`dns_external` → `external`, `public_web` → `dmz`)
- [ ] 2.2 Enforce it at `module import` (manifest validation) and `module generate` (before provisioning)
- [ ] 2.3 Emit an actionable error when a provided capability's zone does not match its required zone
- [ ] 2.4 Leave modules without well-known capabilities free to pick any zone

## 3. Capacity-aware machine-pool selection

- [ ] 3.1 When falling back to the machine pool, compute remaining CPU/memory/disk per machine from already-assigned modules
- [ ] 3.2 Filter out machines that cannot fit the module's `requires.system` floor
- [ ] 3.3 Support multiple modules assigned to one machine
- [ ] 3.4 Emit an actionable no-infrastructure error guiding to `celilo service add` / `celilo machine add`

## 4. Testing

- [ ] 4.1 Unit: selection prefers container service, falls back to machine pool, throws when neither fits
- [ ] 4.2 Unit: machine capacity filter rejects an over-allocated machine
- [ ] 4.3 Unit: zone-requirement enforcement rejects a mismatched zone and passes a matching one
- [ ] 4.4 Integration: `migrate-proxmox-config` creates the service row and existing modules still deploy
