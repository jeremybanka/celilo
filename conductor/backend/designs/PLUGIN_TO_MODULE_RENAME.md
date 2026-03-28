# Module → Module Rename

## Context

The project currently uses "module" to describe importable units that add functionality to a network (e.g., homebridge, dns-external, caddy). The user wants to rename this concept to "module" throughout the entire codebase — code, database, CLI, documentation, file/directory names.

## Scope

~3,700 references across the codebase. Since the project is in Phase 0 with no production data, destructive database migrations are acceptable and no backward compatibility is needed.

## Rename Mapping

| Current | New |
|---------|-----|
| `module` | `module` |
| `Module` | `Module` |
| `MODULE` | `MODULE` |
| `modules` | `modules` |
| `Modules` | `Modules` |
| `MODULES` | `MODULES` |
| `moduleId` | `moduleId` |
| `module_id` | `module_id` |
| `module-import` | `module-import` |
| `conductor/modules/` | `conductor/modules/` |

## Exclusions (DO NOT rename)

- References to Claude Code's own "module" system in `.claude/settings*.json` (e.g., `enabledModules`, `moduleConfigs`) — that's Claude Code terminology, not ours
- Third-party references: npm package names, Ansible Galaxy collection names, Homebridge's own "module" concept within its config templates
- Git history (obviously)

## Implementation Plan

### Phase 1: Database Schema
- Rename tables: `modules` → `modules`, `module_configs` → `module_configs`, `module_integrity` → `module_integrity`, `module_builds` → `module_builds`, `module_infrastructure` → `module_infrastructure`
- Rename columns: `module_id` → `module_id` in all tables (capabilities, secrets, ip_allocations, etc.)
- Create new destructive migration (drop and recreate)

### Phase 2: TypeScript Source Code
- Rename types/interfaces: `Module` → `Module`, `ModuleConfig` → `ModuleConfig`, `ModuleManifest` → `ModuleManifest`, etc.
- Rename functions: `importModule` → `importModule`, `deployModule` → `deployModule`, etc.
- Rename variables: `moduleId` → `moduleId`, `modulePath` → `modulePath`, etc.
- Rename files: `module-import.ts` → `module-import.ts`, `module-build.ts` → `module-build.ts`, etc.

### Phase 3: CLI Commands
- Rename command: `conductor module <subcommand>` → `conductor module <subcommand>`
- Update help text, completion scripts, error messages

### Phase 4: Directory & File Renames
- `conductor/modules/` → `conductor/modules/`
- All `module-*.ts` files → `module-*.ts`
- Test fixtures and test files with "module" in name

### Phase 5: Documentation
- CLAUDE.md, GLOSSARY.md, all design docs
- README files
- Integration test docs

### Phase 6: Verification
- `bun test` — all unit tests pass
- `bun run test:integration` — all integration tests pass
- `bunx biome check src/` — zero lint errors
- `bunx tsc --noEmit` — zero type errors
- `bun run test:completion` — completion tests pass
- Grep for remaining "module" references — only expected exclusions remain

## Risks

- **Missed references**: Some string literals or comments may be missed. Grep verification in Phase 6 catches these.
- **Package file format**: The `.netapp` package format may contain "module" references in metadata — needs checking.
- **Manifest files**: `manifest.yml` files in modules don't currently have a "type: module" field, so no change needed there.

## Decision Points

1. Should the CLI command be `conductor module` or something shorter like `conductor mod`? **Recommendation: `conductor module`** for clarity.

<!-- COMMENT
Yes, conductor module
-->

2. Should the package format change from `.netapp` to something else? **Recommendation: No, `.netapp` is format-agnostic.**

<!-- COMMENT
yes, keep it.
-->