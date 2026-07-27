## Status

**~30% of implementation done (validator built; derivation engine unbuilt).** Archive candidate: **NO**.
Evidence: no `system_config.yml` — still `apps/celilo/schemas/system_config.json` (JSON), no
`base_value`/`derives`/`derived_from` metadata; `src/services/system-config-derivation.ts` does not exist,
no `resolveDerivedValue`/`applyDerivations`; `handleSystemConfigSet` validates but never derives
`apps/celilo/src/cli/commands/system-config.ts:50-113`. Validator IS built and used
`apps/celilo/src/services/system-config-validator.ts`. Gateway derivation exists only in the init path
(`system-init.ts:computeGateway`), not on `system config set`.

## 1. YAML schema

- [ ] 1.1 Create `celilo/schemas/system_config.yml` with all properties — NOT-DONE: schema is still `apps/celilo/schemas/system_config.json` (JSON), loaded from `.json` `system-config.ts:22-24`
- [ ] 1.2 Add `base_value`/`derives`/`derived_from` metadata to zone subnet→gateway — NOT-DONE: no derivation metadata in the schema
- [ ] 1.3 Add defaults/types/patterns; remove `system_config.json` — NOT-DONE: JSON schema still present and canonical (types/patterns exist in it, but it is not removed and there is no YAML replacement)

## 2. Derivation engine

- [ ] 2.1 Create `src/services/system-config-derivation.ts` with `first_usable_ip(cidr)` — NOT-DONE: file does not exist. `firstUsableIp` in `apps/celilo/src/ipam/subnet-parser.ts:49` returns `.10` (first *allocatable container* IP for IPAM, reserving .1-.9), which is NOT the gateway = first-usable semantic this task needs. (A `.1` gateway derivation exists only as `computeGateway` inside `apps/celilo/src/services/system-init.ts:83`.)
- [ ] 2.2 Implement `resolveDerivedValue()` and `applyDerivations()` — NOT-DONE: neither symbol exists in the codebase
- [ ] 2.3 Unit tests for `first_usable_ip` and missing-source error — NOT-DONE: no derivation engine to test (subnet-parser.test.ts covers the IPAM `.10` semantic, not gateway derivation)

## 3. Validator

- [x] 3.1 Create `src/services/system-config-validator.ts` (`validateValue`, `validateKey`) — done: `apps/celilo/src/services/system-config-validator.ts:19,64`; used at `system-config.ts:74-83`
- [x] 3.2 Cover integer range, string pattern, email format, unknown-key error; unit tests — done: `system-config-validator.ts:24-56` (integer min/max, pattern, email) and `:64-74` (unknown key); tests `apps/celilo/src/services/system-config-validator.test.ts`

## 4. Integration

- [x] 4.1a A system-config schema loader exists — DONE (superseded): `loadSchema()` (JSON) `system-config.ts:18-40` — but NOT named `loadSystemConfigSchema()` and loads JSON, not YAML
- [ ] 4.1b `loadSystemConfigSchema()` loading the YAML schema — NOT-DONE: no such loader; no YAML schema
- [x] 4.2a `handleSystemConfigSet()` validates before persisting — done: `system-config.ts:74-83` (validateKey/validateValue)
- [ ] 4.2b `handleSystemConfigSet()` calls `applyDerivations()` after validating — NOT-DONE: `system-config.ts:85-112` writes the value directly; no derivation step
- [ ] 4.3 Setting a base subnet re-derives its gateway on `system config set` — NOT-DONE: no re-derivation on set (only init-time via `computeGateway`)
- [ ] 4.4 Roll back + report on partial derivation failure — NOT-DONE: no derivation, no rollback

## 5. Verify

- [ ] 5.1 `bunx tsc --noEmit` and `bunx biome check src/` — (manual/runtime — not verified here)
- [ ] 5.2 `bun test && bun run test:integration` — subnet derives gateway across zones; re-derive on change; manual override — (manual/runtime — not verified here)
