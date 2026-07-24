## Status

**~100% of implementation done (8/8 impl tasks; 2 verify-only remain).** Archive candidate: **YES**.
Evidence: registry + lookups `apps/celilo/src/capabilities/well-known.ts:20,170,178,207`;
import-time zone/uniqueness enforcement `apps/celilo/src/module/import.ts:324-361`;
generate-time hostname/zone auto-assign `apps/celilo/src/variables/context.ts:61-97`.
Caveat: task 3.1's separate `resources.vm` section was NOT built — sizing routes through
`requires.systems[].resources` instead (CLAUDE.md makes `requires.system` the canonical floor).

**Capabilities touched:** `well-known-capabilities`

## 1. Well-known capability registry

- [x] 1.1 Define `WellKnownCapability` type — done: `apps/celilo/src/capabilities/well-known.ts:20-25` (`canonical_hostname`, `required_zone`, `zone_enforced`, plus `data_schema`)
- [x] 1.2 Populate core entries — DONE (superseded): registry has `public_web` (www/dmz), `dns_registrar` (dns-reg), `dns_internal` (dns-int/**dmz**, not app — see ISS-0156 note), `auth` (auth/secure), `database` (db/secure), `dhcp_server`. Task named `dns_external`; the shipped registry uses `dns_registrar`. `well-known.ts:31-165`
- [x] 1.3 Export `isWellKnown()`, `getWellKnownCapability()`, `validateZoneRequirement()` — done: `well-known.ts:170,178,207`

## 2. Enforcement at import

- [x] 2.1 Assign canonical hostname and required zone — DONE (superseded): assignment happens at **generate** time via `autoAssignFromWellKnown` (`apps/celilo/src/variables/context.ts:61-97`, called `context.ts:224`), not at import; import performs the validation.
- [x] 2.2 Reject enforced-zone conflict with security rationale — done: `apps/celilo/src/module/import.ts:353-357` (`validateWellKnownCapabilities`) and `apps/celilo/src/manifest/validate.ts:304` (`validateZoneRequirements` → `zone-policy.ts:validateModuleZoneRequirements`)
- [x] 2.3 Detect hostname conflict with an already-imported module — DONE (superseded): enforced as capability-uniqueness (1:1 with `canonical_hostname`) `import.ts:338-348` — a second provider of the same well-known capability is rejected.

## 3. Manifest resource defaults

- [x] 3.1 Add `resources.vm` defaults — DONE (superseded): no separate `resources.vm` section exists. Module-recommended resources live in `requires.systems[].resources` (`SystemResourceSchema` cpu/memory/disk/storage/type/zone, `apps/celilo/src/manifest/schema.ts:311-341`), copied into module config at generate (`context.ts:261-324`). The codebase deliberately routes sizing through `requires.system` (CLAUDE.md: canonical floor), so the distinct `resources.vm` overridable-default was intentionally not added. `rootfs_size` → `disk`.
- [x] 3.2 Document defaults are user-overridable, NOT canonical sizing — done: `schema.ts:311-322` describe() strings + `context.ts:268-279` (requires.system is floor; deployed size is system canonical state / ISS-0150)

## 4. Verify

- [ ] 4.1 `bunx tsc --noEmit` and `bunx biome check src/` — (manual/runtime — not verified here)
- [ ] 4.2 `bun test` — registry lookups, zone-enforcement rejection, hostname-conflict detection — (manual/runtime; automated coverage exists for well-known usage + zone validation in the module-import test suite, but not run here)
