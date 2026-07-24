## 1. Well-known capability registry

- [ ] 1.1 Define `WellKnownCapability` type (`canonical_hostname`, `required_zone`, `zone_enforced`) in `src/capabilities/well-known.ts`
- [ ] 1.2 Populate core entries: `public_web` (www/dmz), `dns_external` (dns-ext), `dns_internal` (dns-int/app), `auth` (auth/secure), `database`
- [ ] 1.3 Export `isWellKnown()`, `getWellKnownCapability()`, `validateZoneRequirement()`

## 2. Enforcement at import

- [ ] 2.1 On import, if a provided capability is well-known, assign its canonical hostname and required zone
- [ ] 2.2 Reject import when the manifest/user sets a zone that conflicts with an enforced capability's `required_zone`, with a security-rationale error
- [ ] 2.3 Detect hostname conflicts with an already-imported module and fail with a clear message

## 3. Manifest resource defaults

- [ ] 3.1 Add `resources.vm` (cores / memory / rootfs_size) to the manifest schema as optional module-recommended defaults
- [ ] 3.2 Document that these are defaults (user-overridable) and NOT canonical deployed-instance sizing

## 4. Verify

- [ ] 4.1 `bunx tsc --noEmit` and `bunx biome check src/`
- [ ] 4.2 `bun test` — registry lookups, zone-enforcement rejection, hostname-conflict detection
