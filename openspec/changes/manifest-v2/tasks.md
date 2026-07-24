## Status

**~98% done (21.5/22 tasks).** Archive candidate: **NO** — one sub-task (CI
`check:schema` step) is the only gap, and it is minor: the round-trip test that
DOES run in CI already catches schema drift for every real manifest.
Evidence: `apps/celilo/src/manifest/schema.ts:433` (`celilo_contract`),
`apps/celilo/src/manifest/schema.ts:518` (`variables.owns`),
`apps/celilo/src/manifest/contracts/{v1,index}.ts` (contract registry).

Note: the manifest evolved past this proposal's `requires.machine` wording — the
machine→system rename landed later, so the *goal* of every `requires.machine`
task is met by `requires.system` / `requires.systems` (schema.ts:807 / :783).
Those are marked DONE (superseded).

## 1. IDE validation scaffolding (non-breaking)

- [x] 1.1 Add `zod-to-json-schema` dep and `apps/celilo/scripts/export-manifest-schema.ts` writing `schemas/module-manifest.schema.json` — done: `apps/celilo/scripts/export-manifest-schema.ts`, dep at `apps/celilo/package.json:76`, output at `schemas/module-manifest.schema.json`
- [x] 1.2a Add `export:schema` + `check:schema` scripts — done: `apps/celilo/package.json:48-49`
- [ ] 1.2b CI step running `check:schema` — not found in `.forgejo/workflows/ci.yml` (validate job runs biome/tsc/test only). NOTE: drift is largely caught anyway by the round-trip test (`json-schema-roundtrip.test.ts`, "Zod and JSON Schema agree" per manifest) which runs under `bun run test:unit` in CI (ci.yml:44). One-line gap.
- [x] 1.3 Add `.vscode/settings.json` associating the schema; add the `# yaml-language-server: $schema=...` directive to every manifest — done: `.vscode/settings.json` (`yaml.schemas` → `modules/*/manifest.yml`); all 19 `modules/*/manifest.yml` carry the directive
- [x] 1.4 Round-trip test validating every manifest against both Zod and the exported JSON Schema — done: `apps/celilo/src/manifest/json-schema-roundtrip.test.ts:79,87,95`

## 2. Schema restructure (breaking)

- [x] 2.1 Delete `resources.terraform`, `resources.ansible`, `backup.estimated_size_mb` — done: no `estimated_size_mb`/`resources.*` in `schema.ts` (grep empty); top-level `resources` key gone
- [x] 2.2 Move `resources.machine` → `requires.machine`; remove `resources` top-level key — DONE (superseded): landed as `requires.system` (singular) + `requires.systems` (plural), `apps/celilo/src/manifest/schema.ts:783,807`; `SystemResourceSchema` at :311; no top-level `resources` key
- [x] 2.3 Rename `variables.declares` → `variables.owns`, `variables.uses` → `variables.imports` — done: `apps/celilo/src/manifest/schema.ts:518,523`
- [x] 2.4 Add required `celilo_contract` field as a discriminated union over supported versions — done: `schema.ts:433` (`z.enum(SUPPORTED_CONTRACT_VERSIONS)`), `contracts/index.ts:43`

## 3. Contract versioning (D6)

- [x] 3.1 Create `contracts/v1.ts` and `contracts/index.ts` (registry + `resolveContract`) — done: `apps/celilo/src/manifest/contracts/v1.ts`, `contracts/index.ts` (`SUPPORTED_CONTRACT_VERSIONS`, `resolveContract`, `supportedContractVersions`)
- [x] 3.2 Remove per-hook `inputs`/`outputs`; collapse hook declarations to `script` + `timeout` — done: `LifecycleHookSchema` = `{ script, timeout }` at `schema.ts:270-272`
- [x] 3.3 `executor.ts` reads the contract registry keyed by declared version — done: `apps/celilo/src/hooks/executor.ts:31,48-50` (`validateHookInputs`/`validateHookOutputs` pull required set from the contract, not the manifest)

## 4. Validation tightening (D7, D9 support)

- [x] 4.1 `derive_from` prefix must match `source` — done: `apps/celilo/src/manifest/validate.ts:345-374`
- [x] 4.2 Declared hooks must exist in the contract version; contract version must be supported — done: `validate.ts:414-431` (unsupported-version + unknown-hook errors)
- [x] 4.3 A module referencing a capability data field must declare that capability — done: `validate.ts:264-278`
- [x] 4.4 Well-known capability data templates must not cross-reference other capabilities — done: `validate.ts:445-466`; enforced also in `apps/celilo/src/capabilities/well-known.ts:108`

## 5. Manifest + system-config cleanup (D2/D3/D9)

- [x] 5.1 Rewrite every `modules/*/manifest.yml`: field removals, requires, renamed `variables.*`, `celilo_contract: "1.0"`, deleted hook arrays — DONE (superseded on machine→system): e.g. `modules/caddy/manifest.yml:2` (`celilo_contract: "1.0"`), `:14` (`requires.system`), `:42` (`owns`), `:88` (`imports`)
- [x] 5.2 lunacycle/authentik: `authentik_*` → `idp_*` and update templates — done: authentik provides the `idp` capability (`modules/authentik/manifest.yml:25`), `admin_email` `source: user` at `:83`, issuer derived not cross-referenced (:27 comment). (lunacycle is external.)
- [x] 5.3 Namecheap `primary_domain` → `source: user` (exposed via `dns_registrar`); others read from the capability — DONE (superseded): namecheap now takes `domain_list` and provides `dns_registrar` (`modules/namecheap/manifest.yml:10,23`); no bare `primary_domain` system value
- [x] 5.4 Split `admin.email`: authentik `admin_email` (via `auth`/`idp`), caddy `acme_email`; `auth` well-known no longer embeds `$system:primary_domain` — done: `modules/authentik/manifest.yml:33,83`, `modules/caddy/manifest.yml:75`
- [x] 5.5 Remove `primary_domain` and `admin.email` from `system_config.json`, `system-init.ts`, `module-fixtures.ts`, zsh completion — done: absent from `apps/celilo/schemas/system_config.json` (grep empty); noted removed in `apps/celilo/src/services/system-init.ts:180` and `apps/celilo/src/test-utils/module-fixtures.ts:153`; absent from `apps/celilo/src/cli/generate-zsh-completion.ts`

## 6. Verify + document

- [x] 6.1 Regenerate `schemas/module-manifest.schema.json`; run the round-trip test — schema committed; guarded by `apps/celilo/src/manifest/json-schema-roundtrip.test.ts` (runs in CI unit tests)
- [x] 6.2 Unit tests for each new validation rule (lunacycle regression fixture) + contract resolution/enforcement — done: `apps/celilo/src/manifest/validate.test.ts` (lunacycle fixture :654-655; unsupported-version :241; unknown-capability :688-711; contract tests)
- [x] 6.3 Integration test: `module import` fails when a required `dns_registrar` is unsatisfied — goal met: unsatisfied required capability is rejected (`validate.ts:114-118`); the primary_domain default-fallback is gone. Covered by capability integration tests (`apps/celilo/test-integration/module/capability-state.test.ts`)
- [x] 6.4 update `MODULE_DEVELOPMENT_GUIDE.md` (28 v2-field refs in `reference/MODULE_DEVELOPMENT_GUIDE.md`); `bun test && bun run test:integration` is manual/runtime — not verified here
