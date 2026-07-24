## Status

**~15% of implementation done (1.5/10 impl tasks).** Archive candidate: **NO** (feature largely unbuilt).
Evidence: `CrossModuleDataManager` exists but only as building blocks used for publish-token
retrieval, NOT wired to any function-call flow `apps/celilo/src/services/cross-module-data-manager.ts:273`,
`apps/celilo/src/cli/commands/module-publish.ts:87`; no `requires_function_calls`/`capability_functions`
in the manifest schema or any module; `src/api/module-functions.ts` does not exist; live `modules/dns-external`
does not exist (only `modules/archive/dns-external`); `modules/caddy` has no TSIG/RFC2136 wiring.

**Capabilities touched:** `cross-module-function-calls`

## 1. Manifest schema

- [ ] 1.1 Add `requires_function_calls` (capability, function, phase, parameters, returns) — NOT-DONE: absent from `apps/celilo/src/manifest/schema.ts` and all modules
- [ ] 1.2 Add `capability_functions` provider declaration — NOT-DONE: absent from schema and all modules

## 2. Cross-module data manager

- [x] 2.1 Resolve which module provides a capability — done: `CrossModuleDataManager.findCapabilityProvider` `apps/celilo/src/services/cross-module-data-manager.ts:273-290`
- [ ] 2.2 Invoke the named function at the consumer's configuration phase — NOT-DONE: no invocation/orchestration flow exists. `generateTSIGKey`/`generateSecret` are standalone methods (`cross-module-data-manager.ts:354,370`), never invoked via a function-call mechanism during configuration.
- [x] 2.3a Store return values / encrypt `secret` fields at rest (primitive) — done: `storeConfigData`/`storeSecret` encrypt via master key `cross-module-data-manager.ts:83-154`
- [ ] 2.3b Wire that storage to function-call return values — NOT-DONE: primitives exist but nothing feeds function returns into them (no caller in a config-phase flow)
- [ ] 2.4 Idempotency: re-invoking `generate_tsig_key` returns the existing key — NOT-DONE: `generateTSIGKey` always returns fresh random bytes `cross-module-data-manager.ts:354-360`; no existing-key lookup

## 3. Invocation surface

- [ ] 3.1 Add `src/api/module-functions.ts` tRPC router — NOT-DONE: file does not exist

## 4. Wire TSIG for Caddy + dns-external

- [ ] 4.1 `dns-external` declares `capability_functions: generate_tsig_key` — NOT-DONE: no live `modules/dns-external` (only `modules/archive/dns-external`); no `capability_functions` anywhere
- [ ] 4.2 `caddy` declares `requires_function_calls` → `ddns_tsig_key` — NOT-DONE: `modules/caddy/manifest.yml` has no TSIG/RFC2136/`requires_function_calls` (only a README mention)
- [ ] 4.3 Confirm both modules consume the same key — NOT-DONE: nothing to confirm (feature unbuilt)

## 5. Verify

- [ ] 5.1 `bunx tsc --noEmit` and `bunx biome check src/` — (manual/runtime — not verified here)
- [ ] 5.2 `bun test && bun run test:integration` — provider resolution, secret encryption, idempotent key generation — (manual/runtime — not verified here)
