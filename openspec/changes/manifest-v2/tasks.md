## 1. IDE validation scaffolding (non-breaking)

- [ ] 1.1 Add `zod-to-json-schema` dep and `apps/celilo/scripts/export-manifest-schema.ts` writing `schemas/module-manifest.schema.json`
- [ ] 1.2 Add `export:schema` + `check:schema` scripts and a CI step running `check:schema`
- [ ] 1.3 Add `.vscode/settings.json` associating the schema with `modules/*/manifest.yml`; add the `# yaml-language-server: $schema=...` directive to every manifest
- [ ] 1.4 Add a round-trip test validating every manifest against both the Zod schema and the exported JSON Schema with identical accept/reject

## 2. Schema restructure (breaking)

- [ ] 2.1 Delete `resources.terraform`, `resources.ansible`, `backup.estimated_size_mb`
- [ ] 2.2 Move `resources.machine` → `requires.machine`; remove the `resources` top-level key
- [ ] 2.3 Rename `variables.declares` → `variables.owns`, `variables.uses` → `variables.imports`
- [ ] 2.4 Add required `celilo_contract` field as a discriminated union over supported versions

## 3. Contract versioning (D6)

- [ ] 3.1 Create `contracts/v1.ts` (canonical hook inputs/outputs, required vs optional) and `contracts/index.ts` (registry + `resolveContract`)
- [ ] 3.2 Remove per-hook `inputs`/`outputs` from the schema; collapse hook declarations to `script` + `timeout`
- [ ] 3.3 Update `executor.ts` so `validateHookInputs`/`validateHookOutputs` read the contract registry keyed by the declared version

## 4. Validation tightening (D7, D9 support)

- [ ] 4.1 `derive_from` prefix must match `source` (capability→`$capability:`, system→`$system:`)
- [ ] 4.2 Declared hooks must exist in the contract version; contract version must be supported
- [ ] 4.3 A module referencing a capability data field must declare that capability in `requires.capabilities`
- [ ] 4.4 Well-known capability data templates must not cross-reference other capabilities

## 5. Manifest + system-config cleanup (D2/D3/D9)

- [ ] 5.1 Rewrite every `modules/*/manifest.yml` (+ external lunacycle): field removals, `requires.machine`, renamed `variables.*`, `celilo_contract: "1.0"`, deleted hook arrays
- [ ] 5.2 Fix lunacycle `primary_domain` to read from `$capability:dns_registrar.primary_domain`; rename `authentik_*` → `idp_*` and update its templates
- [ ] 5.3 Namecheap `primary_domain` → `source: user` (still exposed via `dns_registrar` data); other modules read it from the capability and add `dns_registrar` to `requires.capabilities`
- [ ] 5.4 Split `admin.email`: authentik `admin_email` (`source: user`, exposed via `auth`), caddy `acme_email` (`source: user`); `auth` well-known no longer embeds `$system:primary_domain`
- [ ] 5.5 Remove `primary_domain` and `admin.email` from `system_config.json`, `system-init.ts` prompts, `module-fixtures.ts`, and the zsh completion list

## 6. Verify + document

- [ ] 6.1 Regenerate `schemas/module-manifest.schema.json`; run the round-trip test
- [ ] 6.2 Unit tests for each new validation rule (with the lunacycle `source: capability` / `derive_from: $system:` bug as a regression fixture) and contract resolution/enforcement
- [ ] 6.3 Integration test: `module import` fails clearly when a required `dns_registrar` is unsatisfied instead of falling back to a default domain
- [ ] 6.4 `bun test && bun run test:integration`; update `MODULE_DEVELOPMENT_GUIDE.md`
