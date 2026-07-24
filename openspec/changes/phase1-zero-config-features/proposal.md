## Why

The Phase 1 zero-config effort bundles several automation features, but most are owned
by sibling changes (well-known registry contract, generate-time IPAM/zone integration,
system config derivation, the init wizard). The one feature *not* covered by those
siblings is **cross-module function calls** — the mechanism that lets one module invoke
a function on another to obtain a shared secret, so the user never sets it manually.

The motivating case: Caddy needs the same TSIG key that `dns-external` uses for DDNS.
Today the user must generate the key and set it in both modules (`secret set`). With
cross-module function calls, Caddy declares a `requires_function_calls` entry, and at
its configuration phase Celilo asks `dns-external` to `generate_tsig_key`, storing the
result as an encrypted secret owned by both — eliminating the last manual step in the
zero-config install.

**Overlap / dependencies (sibling changes):**
- Depends on `zero-config-module-install` for the generate-time auto-configuration that
  eliminates all *infrastructure* config; this change removes the remaining *secret*
  config step. Together they reach true zero-config for Caddy.
- Depends on the `simplify-module-configuration` well-known-capability contract to know
  which module provides `dns_external`.
- This change deliberately scopes to cross-module function calls ONLY. The other Phase 1
  features listed in the source doc (well-known registry, IPAM, zone-based network
  config, resource defaults, auto-derivation) are owned by the siblings above and are
  NOT re-specified here.

## What Changes

- Add a `requires_function_calls` manifest section: a consumer module declares
  `{ capability, function, phase, parameters, returns }`.
- Add a `capability_functions` provider declaration: a module exposes named functions
  with input/output schemas; an output field typed `secret` is stored encrypted.
- Add a cross-module data manager that, at the consumer's configuration phase, resolves
  which module provides the capability, invokes the named function, and stores the
  return values (secrets encrypted) for the consumer to reference.
- `dns-external` provides `generate_tsig_key`; Caddy consumes it as `ddns_tsig_key`.

## Capabilities

### New Capabilities
- `cross-module-function-calls`: consumer-declared function invocations against a
  provider capability during the configuration phase, with encrypted-secret return
  storage — enabling shared secrets (TSIG keys, OIDC creds) without manual entry.

### Modified Capabilities

<!-- none -->

## Impact

- `src/manifest/schema.ts` — `requires_function_calls` + `capability_functions` sections.
- `src/services/cross-module-data-manager.ts` (new) — resolve provider, invoke, store.
- `src/api/module-functions.ts` (new tRPC router) — the invocation surface.
- `modules/dns-external` — declare `generate_tsig_key`; `modules/caddy` — consume it.
- Secrets typed `secret` in a function's output schema are encrypted at rest.
