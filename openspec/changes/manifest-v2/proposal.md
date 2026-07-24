## Why

`manifest.yml` is the primary contract between a module and Celilo, but the format
grew organically across Phases 0.1–0.4 and accumulated dead fields the loader no
longer reads, ambiguous names (`variables.declares` / `variables.uses`),
misplaced requirements (`resources.machine`), per-manifest hook `inputs`/`outputs`
boilerplate, validation gaps that let incoherent manifests pass, and no IDE
support. This change cleans up and restructures the manifest, introduces a
`celilo_contract` version concept so hooks stop redeclaring their signatures, adds
real-time JSON-Schema-driven editor validation, tightens semantic validation, and
audits system config to remove values whose natural owner is a capability
(`primary_domain`, `admin.email`).

This change overlaps the hook-api-v2 change on three shared surfaces —
`optional.capabilities`, the `celilo_contract` registry, and codegen from
`variables.owns`. manifest-v2 owns the manifest *shape* and the contract registry;
hook-api-v2 owns the TypeScript authoring API layered on top of them.

## What Changes

- Export a JSON Schema from the Zod `ModuleManifestSchema` to a committed
  `schemas/module-manifest.schema.json`, associate it with `modules/*/manifest.yml`
  (workspace setting + per-file directive), and add a CI drift check plus a
  round-trip test.
- Delete dead fields: `resources.terraform`, `resources.ansible`,
  `backup.estimated_size_mb`.
- Move `resources.machine` → `requires.machine`; remove the `resources` top-level key.
- Rename `variables.declares` → `variables.owns` and `variables.uses` →
  `variables.imports`.
- Add a required `celilo_contract` top-level field with an in-code contract-version
  registry that defines the manifest shape and canonical hook inputs/outputs;
  delete per-hook `inputs`/`outputs` arrays; the executor pulls them from the
  registry keyed by the declared contract version.
- Tighten validation: `derive_from` prefix must match `source`; declared hooks must
  exist in the contract version; contract version must be supported; a module
  referencing a capability data field must declare that capability in
  `requires.capabilities`.
- System config audit (D9): remove `primary_domain` (owned by `dns_registrar`) and
  `admin.email` (split into authentik-owned `admin_email` on the `auth` capability
  and caddy-local `acme_email`); well-known capability data templates may not
  cross-reference other capabilities.
- Update the Module Developer's Guide.

## Capabilities

### New Capabilities

- `module-manifest`: the v2 manifest shape, `celilo_contract` versioning + registry,
  JSON-Schema editor validation, tightened semantic validation, and the system-config
  ownership rules (D9).

### Modified Capabilities

<!-- none: introduces a new capability rather than modifying an existing named
     requirement. Shared surfaces (optional.capabilities, variables.owns codegen)
     are coordinated with the hook-api-v2 change. -->

## Impact

- `apps/celilo/src/manifest/schema.ts` — remove dead fields, move `resources.machine`
  → `requires.machine`, rename `variables.*`, add `celilo_contract` discriminated union.
- `apps/celilo/src/manifest/contracts/{v1,index}.ts` — new contract registry + `resolveContract`.
- `apps/celilo/src/manifest/validate.ts` — `derive_from`/`source` prefix rule,
  hook-in-contract rule, supported-version rule, capability-declaration rule,
  well-known cross-capability ban.
- `apps/celilo/src/hooks/executor.ts` — pull hook inputs/outputs from the registry.
- `apps/celilo/src/templates/generator.ts` — read renamed paths.
- `schemas/module-manifest.schema.json` + `export-manifest-schema.ts` + CI check +
  round-trip test + `.vscode/settings.json`.
- Every `modules/*/manifest.yml` (and the external lunacycle manifest) — full rewrite.
- System config: `apps/celilo/schemas/system_config.json`, `system-init.ts`,
  `module-fixtures.ts`, `generate-zsh-completion.ts`, `well-known.ts`; namecheap /
  authentik / caddy manifests.
- `reference/MODULE_DEVELOPMENT_GUIDE.md`.
