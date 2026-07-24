## 1. YAML schema

- [ ] 1.1 Create `celilo/schemas/system_config.yml` with all properties (zones, proxmox, system settings)
- [ ] 1.2 Add `base_value`/`derives`/`derived_from` metadata to each zone's subnet→gateway pair
- [ ] 1.3 Add defaults, types, patterns, integer ranges; remove `system_config.json`

## 2. Derivation engine

- [ ] 2.1 Create `src/services/system-config-derivation.ts` with `first_usable_ip(cidr)`
- [ ] 2.2 Implement `resolveDerivedValue()` and `applyDerivations()`
- [ ] 2.3 Unit tests for `first_usable_ip` and missing-source error

## 3. Validator

- [ ] 3.1 Create `src/services/system-config-validator.ts` (`validateValue`, `validateKey`)
- [ ] 3.2 Cover integer range, string pattern, email format, unknown-key error; unit tests

## 4. Integration

- [ ] 4.1 Add YAML schema loader (`loadSystemConfigSchema()`)
- [ ] 4.2 Modify `handleSystemConfigSet()` to validate then `applyDerivations()`
- [ ] 4.3 Setting a base subnet re-derives its gateway; explicit set of a derived key is treated as override
- [ ] 4.4 On partial derivation failure, roll back and report with context (don't leave half-derived state)

## 5. Verify

- [ ] 5.1 `bunx tsc --noEmit` and `bunx biome check src/`
- [ ] 5.2 `bun test && bun run test:integration` — subnet derives gateway across all zones; re-derive on change; manual override
