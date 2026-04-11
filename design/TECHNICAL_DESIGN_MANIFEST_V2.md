# Technical Design: Module Manifest v2

**Status:** Draft — awaiting review
**Author:** Discussion between @psbanka and Claude, 2026-04-10
**Related:**
- [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](./TECHNICAL_DESIGN_MODULE_LIFECYCLE.md)
- [MODULE_DEVELOPMENT_GUIDE.md](./MODULE_DEVELOPMENT_GUIDE.md)
- [TEMPLATE_VARIABLE_SYNTAX.md](./TEMPLATE_VARIABLE_SYNTAX.md)

---

## Context

`manifest.yml` is the primary contract between a module and Conductor. It declares what a module needs (capabilities, infrastructure), what it exposes (capabilities, hooks), and how its configuration surface is shaped (variables, secrets). Every module in `modules/` has one.

The format grew organically across Phases 0.1 → 0.4. As a result, it has accumulated:

- **Dead fields** the loader no longer reads (`resources.terraform`, `resources.ansible`, `backup.estimated_size_mb`).
- **Ambiguous naming** (`variables.declares` / `variables.uses`).
- **Inconsistent placement** (`resources.machine` is a requirement but lives outside `requires`).
- **Per-manifest contract boilerplate** (hook `inputs`/`outputs` arrays redeclared in every module, with no way to say "I target contract v1").
- **Validation gaps** that let incoherent manifests pass (e.g. `source: capability` with `derive_from: "$system:..."`).
- **No IDE support.** Validation is Zod-based and only runs at `module import` time — authors get no feedback while editing.

This document proposes a cleanup, restructure, and a new *contract version* concept, along with the infrastructure to give module authors real-time feedback in their editors.

---

## User's Vision

From the review conversation:

1. **Module authors should get red-underline feedback in VSCode** while editing `manifest.yml`, not at `module import` time.
2. **Delete dead fields** rather than documenting them.
3. **Restructure** so the manifest reflects the actual mental model: "here's what I require, here's what I provide, here's my config surface."
4. **A module should declare which Conductor contract version it complies with.** That declaration covers the shape of the manifest *and* the canonical inputs/outputs of each lifecycle hook — so modules don't redeclare boilerplate on every hook. If the contract version evolves, old modules stay pinned to the version they target.
5. **Optional hook outputs should be expressed in types, not per-manifest lists.** The contract (maintained in code) defines what's optional; the manifest just says "I implement this hook against contract v1."
6. **Produce a Module Developer's Guide update** so the explanations in this design doc (especially the nuances of `source` / `derive_from` and variable resolution) are discoverable for future authors. `design/MODULE_DEVELOPMENT_GUIDE.md` already exists and should be updated as part of this work.

---

## Current State (grounded in code)

**Loader:** `apps/conductor/src/module/import.ts:89-127` (`readModuleManifest`) reads YAML, parses with `parseYaml()`, validates with the Zod schema at `apps/conductor/src/manifest/schema.ts` (311 lines).

**Extra validators:** `apps/conductor/src/manifest/validate.ts`
- `validateManifest()` (lines 61-94) — YAML + Zod.
- `validateCapabilityRequirements()` (lines 106-126) — checks required capabilities exist in the registry.
- `validateVariableSources()` (lines 136-170) — validates `$capability:` references point at real capabilities.
- `validateZoneRequirements()` (lines 185-223) — zone policy for well-known capabilities.

**What the loader actually reads vs. what the schema accepts:**

| Field | In schema? | Read by code? | Status |
|---|---|---|---|
| `resources.machine` | yes | yes (infrastructure selection) | keep, relocate |
| `resources.terraform` (file list) | yes | **no** — generator globs via `discoverTemplateFiles()` at `templates/generator.ts:816-828` | **delete** |
| `resources.ansible` (file list) | yes | **no** — same | **delete** |
| `backup.estimated_size_mb` | yes | **no** | **delete** |
| `variables.declares` | yes | yes (module config interview, template injection) | keep, rename |
| `variables.uses` | yes | yes (`templates/generator.ts:681-709` injects capability data into Ansible host_vars) | keep, rename |
| `hooks.<name>.inputs` / `outputs` | yes | yes — runtime-enforced by `validateHookInputs` / `validateHookOutputs` at `hooks/executor.ts:32-70` | replace with contract version |

**Variable resolution:** Single resolver at `apps/conductor/src/variables/resolver.ts:43-238`. Handles `self`, `system`, `system_secret`, `secret`, `capability`. Infrastructure variables resolved separately at `apps/conductor/src/services/infrastructure-variable-resolver.ts:39-100`.

---

## Design Decisions

### D1. Real-time IDE validation via JSON Schema export

**Problem:** Zod schemas live in TypeScript and run at `module import` time. Editors can't see them.

**Solution:** Generate a JSON Schema from the Zod schema and associate it with `modules/*/manifest.yml`. The YAML Language Server (`redhat.vscode-yaml`) consumes JSON Schema and produces red underlines, autocomplete, and hover docs — the same machinery it uses for `package.json`, `docker-compose.yml`, etc.

**Mechanism:**

1. **Generator script.** Add a script (e.g. `apps/conductor/scripts/export-manifest-schema.ts`) that imports `ModuleManifestSchema` from `apps/conductor/src/manifest/schema.ts`, runs it through `zod-to-json-schema` (~8KB npm package, already in the ecosystem), and writes the result to a committed file.

2. **Committed schema file.** `schemas/module-manifest.schema.json` at the repo root. Committed (not generated on checkout) so:
   - The schema works without a prior build step.
   - PRs diff the schema, making contract changes visible during review.
   - GitHub-raw URLs resolve to the committed file for anyone who wants to consume it from outside the monorepo.

3. **Association.** Two complementary mechanisms:
   - **Workspace setting** in `.vscode/settings.json`:
     ```json
     {
       "yaml.schemas": {
         "./schemas/module-manifest.schema.json": "modules/*/manifest.yml"
       }
     }
     ```
     Applies to anyone who opens the repo in VSCode with the YAML extension.
   - **Per-file directive** at the top of each manifest:
     ```yaml
     # yaml-language-server: $schema=../../schemas/module-manifest.schema.json
     ```
     Redundant with the workspace setting, but works outside VSCode (Neovim's `yamlls`, JetBrains IDEs) and survives if someone opens a single file.

4. **Drift prevention.** Add a CI check (`bun run check:schema` or equivalent) that:
   - Regenerates the JSON Schema in-memory.
   - Compares it byte-for-byte to the committed `schemas/module-manifest.schema.json`.
   - Fails with "Schema is stale — run `bun run export:schema`" if they differ.

5. **Round-trip test.** A Vitest that loads every `modules/*/manifest.yml`, validates it against the exported JSON Schema *and* the Zod schema, and asserts both accept-or-reject identically. Catches cases where `zod-to-json-schema` loses fidelity.

**Caveats** — the author of every future schema change needs to understand these:

- **Custom `.refine()` / `.superRefine()` logic does NOT survive the export.** Cross-field rules (e.g. "if `source` is `capability` then `derive_from` must start with `$capability:`") are Zod closures that `zod-to-json-schema` cannot represent. These still need to live in `validateManifest()`, and only produce errors at `module import` time, not in the editor. The editor catches structural errors (missing fields, wrong types, invalid enums, pattern mismatches); the runtime validator catches semantic errors.
- **Discriminated unions work** — `zod-to-json-schema` emits `oneOf` + `allOf` patterns that the YAML language server handles.
- **Descriptions propagate.** `z.string().describe("...")` → JSON Schema `description`, which the YAML extension renders on hover. This gives us a cheap path to inline documentation: add `.describe()` everywhere and module authors get hover docs for free.

### D2. Bucket 1 — Dead field removal (non-breaking)

Delete from the schema, and from every existing manifest:

- `resources.terraform` — the file list
- `resources.ansible` — the file list
- `backup.estimated_size_mb`

These are pure deletions. The loader already ignores the file lists (generator globs `conductor/terraform/**` etc.), and nothing reads `estimated_size_mb`. No functional change.

The `resources` top-level key is renamed/moved as part of D4 below, so the remaining `resources.machine` block moves to `requires.machine`.

### D3. Bucket 2 — Module hygiene fixes (orthogonal but in scope)

These are not schema changes — they're fixes to *specific* modules that the review surfaced. Included here because they happen alongside the schema work.

**D3.1 — `modules/lunacycle/manifest.yml`:** Fix `primary_domain` so it reads from the DNS registrar capability (confirmed: the dns_registrar is the owner of this information):

```yaml
- name: primary_domain
  type: string
  required: false
  description: Primary domain for this deployment
  source: capability
  derive_from: "$capability:dns_registrar.primary_domain"
```

> **Broader implication:** This fix exposes that `$system:primary_domain` is itself architecturally wrong — the DNS registrar capability is the natural owner of "primary domain," and system config is shadowing it. This audit is pursued in depth under **D9** below, which removes `$system:primary_domain` entirely and produces an inventory of every other system config key. Both the lunacycle fix and the system-wide cleanup land together in Phase 2 (the big-bang rewrite).

**D3.2 — `modules/lunacycle/manifest.yml`:** Rename IDP-specific variable names to be implementation-agnostic:

- `authentik_base_url` → `idp_base_url` (and update `derive_from` to `$capability:idp.auth_url` as already written)
- `authentik_application` → `idp_application` (or `idp_app_slug`)

Plus: update any `.j2` / `.tf.tpl` templates in `modules/lunacycle/conductor/` that reference the old variable names.

### D4. Bucket 3a — Restructure: `resources.machine` → `requires.machine`

**Rationale:** After D2 deletions, the only thing left under `resources` is `machine`, which is literally "I require infrastructure matching this shape." That's a requirement, not a resource. Grouping it under `requires` alongside `requires.capabilities` reflects the actual mental model.

**Before:**
```yaml
requires:
  capabilities:
    - name: public_web
      version: 2.0.0
resources:
  machine:
    cpu: 1
    memory: 512
    disk: 10
    storage: local-lvm
    zone: app
```

**After:**
```yaml
requires:
  capabilities:
    - name: public_web
      version: 2.0.0
  machine:
    cpu: 1
    memory: 512
    disk: 10
    storage: local-lvm
    zone: app
```

The `resources` top-level key is removed entirely.

This is a breaking change to the manifest format — every existing manifest needs updating. See the migration strategy in the Implementation Plan.

### D5. Bucket 3b — Rename `variables.declares` / `variables.uses`

**Current semantics:**
- `declares` = "variables owned by this module; stored in its config table; exposed to its own templates as `$self:`"
- `uses` = "references to other modules' capability data; injected into this module's Ansible host_vars under the referenced name"

**Proposed rename:**

| Old | New | Why |
|---|---|---|
| `variables.declares` | `variables.owns` | "Declares" is neutral and misleading — the module *owns* these values, they're part of its config surface. |
| `variables.uses` | `variables.imports` | "Uses" is too generic — every template "uses" variables. `imports` signals "pulling in from elsewhere," which is exactly what this does. |

Alternative names considered: `config`/`refs`, `provides`/`consumes` (conflicts with capability provides), `own`/`borrow`. `owns`/`imports` reads best in practice — happy to revisit in review.

Like D4, this is breaking — every manifest needs updating.

### D6. Contract versioning (the big new concept)

**Problem today:** Every module redeclares the same `inputs`/`outputs` boilerplate on every hook. For example, `on_restore` always takes `restore_dir` and `schema_version` as inputs and returns `restored_items` as output — but every module that implements `on_restore` writes that out again. If the canonical contract for `on_backup` ever changes (say, adds a required `compression_level` input), we'd have to hunt through every module and update the arrays.

**Proposed:** Introduce a `conductor_contract` top-level field:

```yaml
conductor_contract: "1.0"

id: lunacycle
name: LunaCycle
version: 1.0.0
# ...
```

**Semantics:**

- `conductor_contract` is a semver string identifying which version of the Conductor module contract this manifest complies with. Separate from the *module's* `version` field, which is the module's own semver.

- Conductor ships with a registry of contract versions in code (e.g. `apps/conductor/src/manifest/contracts/v1.ts`). Each contract version defines:
  - The shape of the manifest (what fields are allowed, required, deprecated).
  - The canonical signature of every lifecycle hook — inputs, outputs, which are required vs optional.
- The Zod schema becomes a *discriminated union over contract version.* When `conductor_contract: "1.0"` is declared, the v1.0 schema applies. When `conductor_contract: "2.0"` is declared, the v2.0 schema applies. Both can coexist in the repo.
- Hook declarations collapse to just the script + timeout:
  ```yaml
  hooks:
    on_backup:
      script: ./conductor/scripts/backup.ts
      timeout: 120000
    on_restore:
      script: ./conductor/scripts/restore.ts
      timeout: 120000
  ```
  No more per-manifest `inputs`/`outputs` arrays. The contract version supplies them.
- `validateHookInputs` / `validateHookOutputs` still run at execution time — but they look up the expected contract from the contract version registry, not from the manifest. This preserves the safety net ("you forgot to update the script when the schema changed") without the manifest boilerplate.
- **Optional outputs are expressed in the contract definition**, not the manifest. E.g.:
  ```ts
  // contracts/v1.ts
  export const V1_HOOKS = {
    on_backup: {
      inputs: { backup_dir: { required: true } },
      outputs: {
        artifact_count: { required: true },
        size_bytes: { required: true },
        schema_version: { required: true },
        compression: { required: false },
      },
    },
    // ...
  } as const;
  ```

**Migration:** Existing modules get `conductor_contract: "1.0"` stamped on them, and their `inputs`/`outputs` arrays are deleted. The v1.0 contract in the registry mirrors what's in those arrays today, so behavior is unchanged.

**Why contract versioning and not just a single canonical definition?**
- Future-proofing: if we need to change hook signatures (add required inputs, rename outputs), we mint v2.0 without breaking v1.0 modules.
- Legibility: module authors can grep the contract file for "what does `on_backup` actually promise?" rather than digging through source.
- Testability: the contract registry is a single source of truth that tests can assert against.

### D7. Validation tightening

Add runtime checks in `validateManifest()` that JSON Schema can't express:

1. **`derive_from` prefix must match `source`.** If `source: capability`, `derive_from` must reference only `$capability:...` and `{variable}` patterns (and it's an error if it references `$system:` or `$self:`). Same for `source: system` → `$system:` or `{variable}` only. This is the check that would have caught the lunacycle `primary_domain` bug at import time.
2. **Hook name must be known in the declared contract version.** If a manifest declares `hooks.on_foo` and `on_foo` isn't in the v1.0 contract, reject.
3. **Contract version must be supported.** Unknown contract versions → clear error with list of supported versions.

### D8. Module Developer's Guide update

`design/MODULE_DEVELOPMENT_GUIDE.md` already exists. As part of this work, add sections for:

- The distinction between `variables.owns` and `variables.imports` (with the "what does it mean to declare a variable?" question answered explicitly).
- How `source` and `derive_from` interact, including the nuance that `derive_from` is a template string and can mix references — which is why the prefix appears even when `source` already names the category.
- The contract version concept and how to pick one.
- How to enable IDE validation (workspace setting + per-file directive).
- How to target multiple contract versions during a transition.

This section is written *after* the schema work lands so we can reference the final shape.

### D9. System config audit — "avoid system variables if possible"

**Principle:** System config should not hold values whose natural owner is a specific capability provider. Any value a capability could own belongs in the capability, not in system config. Unused keys are YAGNI violations and should be removed. The inventory below drives a targeted removal plan.

**Audit method:**
1. Enumerated every leaf key in `apps/conductor/schemas/system_config.json` (18 keys total).
2. Searched `modules/**` and the external `~/hobby/lunacycle` repo for every `$system:` interpolation.
3. Searched `apps/conductor/src/**/*.ts` for every internal consumption (template generation, zone planning, init, completion, variable resolution).
4. Cross-referenced `well-known.ts` and every `provides.capabilities` block to detect keys re-exposed via a capability.

**Key findings:**
- **Zero strictly-unused keys.** Every entry is consumed either by module templates or by Conductor's internal planning code.
- **One clear redundancy:** `primary_domain` is re-exposed by the `dns_registrar` capability (via namecheap) and is also referenced directly by the `auth` well-known capability at `apps/conductor/src/capabilities/well-known.ts:103`. Two owners for the same value. **Decision: remove from system config.**
- **One split:** `admin.email` is referenced by authentik and caddy manifests but no capability re-exposes it. On inspection the two consumers are not actually reading the same concept — caddy wants an ACME contact email (could be `webmaster@`), authentik wants the operator's admin-user email. Collapsing them into one system key forces them to be identical, which isn't right. **Decision: remove from system config and split into two separately-configurable values** — authentik takes an `admin_email` as `source: user` input and exposes it through the `auth` capability as `admin_email`; caddy takes its own `source: user` input named `acme_email` with no default. This kills the system-config key and makes the two concepts independent.
- **13 network/infrastructure keys** (`network.bridge`, `network.{dmz,app,secure,internal}.{subnet,gateway,vlan}`) and **2 DNS keys** (`dns.primary`, `dns.fallback`) plus **`ssh.public_key`** are all actively consumed by Conductor's own template generator, zone allocator, and system initializer. These are internal scaffolding, not a module-facing interop surface. They stay.
- **Firm rule for well-known capability templates:** data templates in well-known capability definitions (`apps/conductor/src/capabilities/well-known.ts`) must not cross-reference other capabilities. Cross-capability derivation creates implicit ordering dependencies between capability providers. If an auth-capability value needs the primary domain, the authentik module derives it in its own manifest and exposes it through `provides.capabilities[].data` — the well-known capability itself never reaches across.

#### Inventory

| Key | Module `$system:` refs | Conductor internal refs | Classification |
|---|---:|---:|---|
| `primary_domain` | 7 | 84 | **REMOVE** — owned by `dns_registrar` capability |
| `admin.email` | 2 | 17 | **REMOVE** — split into `$capability:auth.admin_email` and caddy-local `acme_email` |
| `network.bridge` | 4 | 10 | KEEP — infrastructure scaffolding |
| `network.dmz.subnet` | 0 | 29 | KEEP — internal zone planning |
| `network.dmz.gateway` | 1 | 8 | KEEP — internal + caddy |
| `network.dmz.vlan` | 1 | 10 | KEEP — internal + caddy |
| `network.app.subnet` | 0 | 9 | KEEP — internal zone planning |
| `network.app.gateway` | 3 | 4 | KEEP — internal + modules |
| `network.app.vlan` | 3 | 3 | KEEP — internal + modules |
| `network.secure.subnet` | 0 | 7 | KEEP — reserved for future zones |
| `network.secure.gateway` | 0 | 2 | KEEP — reserved |
| `network.secure.vlan` | 0 | 2 | KEEP — reserved |
| `network.internal.subnet` | 0 | 7 | KEEP — internal zone planning |
| `network.internal.gateway` | 0 | 2 | KEEP — reserved |
| `network.internal.vlan` | 0 | 1 | KEEP — reserved |
| `dns.primary` | 0 | 41 | KEEP — resolver config on provisioned hosts |
| `dns.fallback` | 0 | 20 | KEEP — resolver config |
| `ssh.public_key` | 5 | 25 | KEEP — LXC provisioning, cross-module |

**Reference anchors for verification:**
- Schema: `apps/conductor/schemas/system_config.json` lines 7-116
- Well-known capabilities: `apps/conductor/src/capabilities/well-known.ts` lines 31-131 (auth capability references `$system:primary_domain` at line 103)
- `dns_registrar` data schema: exposes `primary_domain` via namecheap manifest at `modules/namecheap/manifest.yml` lines 6-14

#### Removal plan for `primary_domain`

This is the only unambiguous removal. The work is:

1. **Namecheap module** (`modules/namecheap/manifest.yml`): change the `primary_domain` variable from `source: system, derive_from: "$system:primary_domain"` to `source: user` with no derivation. The user enters their primary domain when they configure namecheap. Namecheap then re-exposes it through the `dns_registrar` capability data block (which it already does).
2. **Every other module** that currently reads `$system:primary_domain` — authentik, caddy, and the external lunacycle module — changes its variable to `source: capability, derive_from: "$capability:dns_registrar.primary_domain"`. This also means those modules now formally `requires.capabilities: [dns_registrar]`, which most of them probably already do implicitly for other reasons.
3. **`auth` well-known capability** at `well-known.ts:103` currently builds `issuer_url` from `'https://auth.$system:primary_domain'`. This becomes `'https://auth.$capability:dns_registrar.primary_domain'` — *if* the capability data resolver supports cross-capability references in template strings. If it doesn't, the fix is architectural: the capability-providing module (authentik) derives `issuer_url` in its own manifest from `$capability:dns_registrar.primary_domain` and exposes it through `provides.capabilities[].data`, rather than the well-known template reaching across capabilities itself. The latter is cleaner regardless and is the proposed fix.
4. **System config schema** at `apps/conductor/schemas/system_config.json`: remove `primary_domain` from the required properties and from defaults.
5. **`system init` flow** in `apps/conductor/src/services/system-init.ts`: remove the `primary_domain` prompt. Users now provide it during namecheap module configuration.
6. **Test fixtures** in `apps/conductor/src/test-utils/module-fixtures.ts`: drop `primary_domain` from the default system config fixture.
7. **CLI completion** at `apps/conductor/src/commands/generate-zsh-completion.ts`: remove `primary_domain` from the known system config keys list.
8. **Documentation** — any references to `$system:primary_domain` in `design/` or README files become `$capability:dns_registrar.primary_domain`.

**Consequence for systems without a `dns_registrar` module:** A system with no DNS registrar installed has no primary domain concept at all. That is the right answer. If you aren't managing DNS, why does Conductor need to know your domain? Previously this was possible ("homelab.local" was the default); post-cleanup, modules that need a primary domain declare that they require the `dns_registrar` capability, and `module import` fails with a clear error if it's not satisfied.

#### Removal plan for `admin.email`

Smaller change than `primary_domain` — only two modules touch it, no system-wide cascade:

1. **Authentik module** (`modules/authentik/manifest.yml`): replace the `$system:admin.email` reference with a new `admin_email` variable, `source: user`, no default. Expose it through `provides.capabilities` on the `auth` capability as `admin_email` so any module that needs "the operator's admin email" reads `$capability:auth.admin_email`.
2. **Caddy module** (`modules/caddy/manifest.yml`): replace the `$system:admin.email` reference with a new `acme_email` variable, `source: user`, no default. This is deliberately NOT the same as authentik's admin email — caddy's ACME contact is a separate concept and the operator should be able to use a different address (e.g. `webmaster@`).
3. **System config schema** at `apps/conductor/schemas/system_config.json`: remove the `admin.email` key and its default.
4. **`system init` flow** in `apps/conductor/src/services/system-init.ts`: remove the `admin.email` prompt. Operators now provide these emails when they configure authentik and caddy.
5. **Test fixtures** in `apps/conductor/src/test-utils/module-fixtures.ts`: drop `admin.email` from the default system config fixture.
6. **CLI completion** at `apps/conductor/src/commands/generate-zsh-completion.ts`: remove `admin.email` from the known system config keys list.
7. **Documentation** — any `$system:admin.email` references in `design/` or README files get rewritten to point at the appropriate capability/module-local variable.

---

## Implementation Plan

Three phases: one to unblock IDE authoring (non-breaking), one big-bang breaking change that touches every manifest and the schema at once, and one to update docs once the shape is final. There's no PR discipline reason to split the breaking work further — Conductor has no users in Phase 0, the changes are hard-cut with no compatibility shim, and doing the per-manifest rewrite eight times in eight phases would be pointless churn.

### Phase 1 — IDE validation scaffolding (non-breaking)

Ship the JSON Schema export infrastructure against the *current* schema, so authors get immediate feedback on the format as-is. Non-breaking; lands first so authors get red underlines while Phase 2 is still being written.

- Add `zod-to-json-schema` dependency to `apps/conductor`.
- Add `apps/conductor/scripts/export-manifest-schema.ts` that writes `schemas/module-manifest.schema.json`.
- Add `bun run export:schema` script in `apps/conductor/package.json`.
- Add `bun run check:schema` that regenerates in-memory and compares.
- Add CI step running `check:schema`.
- Add `.vscode/settings.json` entry associating the schema with `modules/*/manifest.yml`.
- Add a vitest at `apps/conductor/test/manifest/json-schema-roundtrip.test.ts` that validates every existing manifest against both the Zod schema and the exported JSON Schema, asserting identical accept/reject.
- Add `# yaml-language-server: $schema=...` directive to every existing manifest.

**Exit criteria:** Opening `modules/caddy/manifest.yml` in VSCode shows hover docs and red underlines for structural errors.

### Phase 2 — The big-bang rewrite

Single breaking change. Touches the schema, every manifest, the system config, and several Conductor internals in one pass. No backward compatibility shims, no transition windows — hard cut. Every modification is mechanical once the schema is in place; batching them together means every manifest gets rewritten once instead of four times.

**Schema changes (D2, D4, D5, D6, D7):**
- Remove `resources.terraform`, `resources.ansible`, `backup.estimated_size_mb` from `ModuleManifestSchema` (D2).
- Move `resources.machine` → `requires.machine`; remove the `resources` top-level key entirely (D4).
- Rename `variables.declares` → `variables.owns` and `variables.uses` → `variables.imports` (D5).
- Add required `conductor_contract` top-level field, enum of supported versions, starting with `"1.0"` (D6).
- Create `apps/conductor/src/manifest/contracts/v1.ts` defining V1 hook signatures (mirrors the inputs/outputs currently in the manifests) and `apps/conductor/src/manifest/contracts/index.ts` registry + `resolveContract(version)` helper (D6).
- Remove `hooks.<name>.inputs` and `hooks.<name>.outputs` from the schema; the contract registry supplies them (D6).
- Update `apps/conductor/src/hooks/executor.ts` so `validateHookInputs` / `validateHookOutputs` pull expected inputs/outputs from the contract registry, keyed by the manifest's declared contract version, instead of from the manifest (D6).
- Add `derive_from`-prefix-matches-`source` validation in `apps/conductor/src/manifest/validate.ts` (D7).
- Add "declared hooks must exist in the contract version" validation (D7).
- Add "contract version must be supported" validation (D7).
- Add "if a module references a capability data field, it must declare the capability in `requires.capabilities`" validation (D9 support).

**Manifest rewrites (every file under `modules/*` + external `~/hobby/lunacycle`):**
- Strip `resources.terraform`, `resources.ansible`, `backup.estimated_size_mb`.
- Move `resources.machine` → `requires.machine`.
- Rename `variables.declares` → `variables.owns` and `variables.uses` → `variables.imports`.
- Stamp `conductor_contract: "1.0"` at the top.
- Delete `inputs`/`outputs` arrays from every hook declaration.
- Fix lunacycle `primary_domain` to read from `$capability:dns_registrar.primary_domain` (D3.1).
- Rename `authentik_*` → `idp_*` in lunacycle and update any templates in `modules/lunacycle/conductor/` (or equivalent external path) that reference the old names (D3.2).

**System config cleanup (D9):**
- Namecheap: `primary_domain` becomes `source: user` with no derivation; continues to expose it via `provides.capabilities[].data`.
- Authentik: any `$system:primary_domain` reference becomes `$capability:dns_registrar.primary_domain`. Add `dns_registrar` to `requires.capabilities` if not already there. Replace `$system:admin.email` with a new `admin_email` variable (`source: user`, no default) exposed through the `auth` capability as `admin_email`.
- Caddy: any `$system:primary_domain` reference becomes `$capability:dns_registrar.primary_domain`. Add `dns_registrar` to `requires.capabilities`. Replace `$system:admin.email` with a new `acme_email` variable (`source: user`, no default). Explicitly NOT the same as authentik's `admin_email`.
- `auth` well-known capability at `apps/conductor/src/capabilities/well-known.ts:103`: stop embedding `$system:primary_domain` in the `issuer_url` template. The derivation moves to the authentik module, which derives `issuer_url` from `$capability:dns_registrar.primary_domain` and exposes it through `provides.capabilities[].data`. The well-known capability definition no longer cross-references other capabilities. Codify this as a rule in `validate.ts`.
- Remove `primary_domain` and `admin.email` from `apps/conductor/schemas/system_config.json`.
- Remove the corresponding prompts from `apps/conductor/src/services/system-init.ts`.
- Drop both keys from the test fixture at `apps/conductor/src/test-utils/module-fixtures.ts`.
- Drop both keys from the zsh completion list at `apps/conductor/src/commands/generate-zsh-completion.ts`.
- Update every `design/` and README reference to `$system:primary_domain` or `$system:admin.email` to point at the new location.

**Code updates:**
- `apps/conductor/src/module/import.ts` plumbs the contract version through to the validator.
- `apps/conductor/src/templates/generator.ts` reads the renamed paths (`requires.machine`, `variables.owns`, `variables.imports`).
- Any other file grepping for `resources.machine`, `variables.declares`, or `variables.uses` gets updated to the new paths.

**Regenerate** `schemas/module-manifest.schema.json` and run the round-trip test.

**Tests added:**
- Unit tests for every new validation rule, with the original lunacycle `source: capability` / `derive_from: $system:...` bug as a regression fixture.
- Unit tests for contract resolution and hook input/output enforcement via the registry.
- Integration test: on a fresh system with no `dns_registrar` module installed, `module import` for any module declaring `requires.capabilities: [dns_registrar]` fails with a clear "capability not satisfied" error instead of silently falling back to `homelab.local`.
- Full `bun test && bun run test:integration` must pass before this phase is considered done.

### Phase 3 — Module Developer's Guide update (D8)

- Update `design/MODULE_DEVELOPMENT_GUIDE.md` with the sections listed in D8.
- Cross-link from `schemas/module-manifest.schema.json`'s root `description` field back to the guide.

---

## Testing Strategy

- **Unit tests:** `apps/conductor/test/manifest/*` — Zod schema acceptance/rejection, validator edge cases, contract resolution, `derive_from`/`source` mismatch detection.
- **Round-trip test:** Every `modules/*/manifest.yml` must validate against both the Zod schema and the exported JSON Schema, with identical accept/reject outcomes.
- **Integration tests:** `bun run test:integration` — `module import` on every existing module should succeed after each phase.
- **CI schema drift check:** `bun run check:schema` fails the build if `schemas/module-manifest.schema.json` is out of sync with the Zod source.
- **E2E tests:** Ask before running. Relevant because Phase 5 touches the template generator's reads of `resources.machine`; if anything deploys differently, E2E will surface it.

---

## Critical Files

### New files
- `schemas/module-manifest.schema.json` — exported JSON Schema (committed)
- `apps/conductor/scripts/export-manifest-schema.ts` — generator script
- `apps/conductor/src/manifest/contracts/v1.ts` — Contract v1 definition
- `apps/conductor/src/manifest/contracts/index.ts` — Contract registry
- `apps/conductor/test/manifest/json-schema-roundtrip.test.ts`
- `.vscode/settings.json` — workspace schema association (create if absent)

### Modified files
- `apps/conductor/src/manifest/schema.ts` — schema restructure (D2, D4, D5, D6)
- `apps/conductor/src/manifest/validate.ts` — new cross-field validations (D7, D9 cross-capability rule)
- `apps/conductor/src/hooks/executor.ts` — pull inputs/outputs from contract registry instead of manifest (D6)
- `apps/conductor/src/templates/generator.ts` — update paths for renamed fields (D5)
- `apps/conductor/src/module/import.ts` — plumb contract version through
- `apps/conductor/package.json` — add `zod-to-json-schema` dep, add scripts
- Every `modules/*/manifest.yml` + external `~/hobby/lunacycle` manifest — full rewrite in Phase 2 (field removals, restructure, contract stamp, hook cleanup, YAML-LS directive)
- `apps/conductor/schemas/system_config.json` — remove `primary_domain` and `admin.email` (D9)
- `apps/conductor/src/services/system-init.ts` — remove `primary_domain` and `admin.email` prompts (D9)
- `apps/conductor/src/test-utils/module-fixtures.ts` — drop both keys from default fixture (D9)
- `apps/conductor/src/commands/generate-zsh-completion.ts` — drop both keys from completion list (D9)
- `apps/conductor/src/capabilities/well-known.ts` — `auth` capability no longer references `$system:primary_domain` at line 103 (D9)
- `modules/namecheap/manifest.yml` — `primary_domain` becomes `source: user` (D9)
- `modules/authentik/manifest.yml` — reads `primary_domain` from `$capability:dns_registrar.primary_domain`; gains new `admin_email` variable exposed via the `auth` capability; derives `issuer_url` from the dns_registrar capability (D9)
- `modules/caddy/manifest.yml` — reads `primary_domain` from `$capability:dns_registrar.primary_domain`; gains new `acme_email` variable (D9)
- `design/MODULE_DEVELOPMENT_GUIDE.md` — documentation update (Phase 3)

### Reference files
- `apps/conductor/src/variables/resolver.ts` — variable resolution
- `apps/conductor/src/variables/declarative-derivation.ts` — `derive_from` handling
- `apps/conductor/src/services/infrastructure-variable-resolver.ts` — `source: infrastructure`
- `apps/conductor/schemas/system_config.json` — current system config schema (18 keys; dropping to 16 after Phase 2)
- `design/TECHNICAL_DESIGN_MODULE_LIFECYCLE.md` — broader module lifecycle

---

## Decisions

Resolved during review — recorded for traceability:

- **Contract version format:** `conductor_contract: "1.0"` (major.minor string). Leaves room for additive changes without forcing a major bump. Full `"1.0.0"` semver is overkill; bare `"v1"` hides the additive-change concept.
- **`schemas/` directory location:** repo root (`schemas/module-manifest.schema.json`). Easier for external tools and raw-GitHub URLs to reach than a nested `apps/conductor/schemas/` path.
- **Variable rename:** `variables.declares` → `variables.owns`, `variables.uses` → `variables.imports`. Final names.
- **Phase granularity:** three phases (IDE scaffolding → big-bang rewrite → docs). No compatibility shims, no transition windows, no accepting the old names during rollout.
- **`admin.email` disposition:** remove from system config; split into `$capability:auth.admin_email` (authentik-owned) and caddy-local `acme_email`. These are deliberately independent.
- **Cross-capability references in well-known capability templates:** not allowed. Well-known capability definitions in `apps/conductor/src/capabilities/well-known.ts` must not embed references to other capabilities in their data templates. If a capability value depends on another capability, the module that *provides* the capability derives it in its own manifest and exposes it through `provides.capabilities[].data`. Codified as a validator in Phase 2.
- **Capability versioning:** out of scope for this design. `requires.capabilities[].version` and `provides.capabilities[].version` stay as per-capability semver and are not folded into the contract-version registry.

---

## Non-Goals

Explicitly *not* in scope for this design doc:

- Multi-Proxmox-service disambiguation (the `target_node` question) — separate design discussion.
- Capability versioning overhaul.
- Rewriting the variable resolver.
- Changing the template engine (`$self:`, `${self:}`, etc. stay as-is).
- JSON Schema hosting / publishing beyond the committed file in-repo.
