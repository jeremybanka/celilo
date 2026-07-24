## 1. Manifest schema

- [ ] 1.1 Add `requires_function_calls` (capability, function, phase, parameters, returns) to the consumer manifest schema
- [ ] 1.2 Add `capability_functions` provider declaration (name, input_schema, output_schema; output fields may be typed `secret`)

## 2. Cross-module data manager

- [ ] 2.1 Create `src/services/cross-module-data-manager.ts`: resolve which module provides the requested capability
- [ ] 2.2 Invoke the named function with the declared parameters at the consumer's configuration phase
- [ ] 2.3 Store return values as module config; encrypt any field typed `secret` at rest
- [ ] 2.4 Idempotency: re-invoking `generate_tsig_key` returns the existing key rather than a new one

## 3. Invocation surface

- [ ] 3.1 Add `src/api/module-functions.ts` tRPC router exposing provider functions

## 4. Wire TSIG for Caddy + dns-external

- [ ] 4.1 `dns-external` manifest declares `capability_functions: generate_tsig_key`
- [ ] 4.2 `caddy` manifest declares `requires_function_calls` → store as `ddns_tsig_key`
- [ ] 4.3 Confirm both modules consume the same key (Knot DDNS auth and Caddy RFC2136 provider)

## 5. Verify

- [ ] 5.1 `bunx tsc --noEmit` and `bunx biome check src/`
- [ ] 5.2 `bun test && bun run test:integration` — provider resolution, secret encryption, idempotent key generation
