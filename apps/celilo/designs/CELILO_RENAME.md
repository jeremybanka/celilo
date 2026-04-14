# Design: Rename `celilo` to `celilo`

## Context

The project is being renamed from "Celilo" to "Celilo". The name
"celilo" refers to the 15,000-year gathering place at Celilo Falls on
the Columbia River, where dozens of tribal nations came together to
trade and share resources — a fitting metaphor for a capability system
where modules provide services to each other.

The npm org `@celilo` has been registered and `@celilo/capabilities@0.1.0`
is published. The codebase currently has **~7,400 occurrences** of
"celilo" across code, docs, YAML, HCL, shell, and directory names.

This design covers what changes, what stays, what order to do it in,
and the migration path for existing installs.

## Inventory

| Category | Occurrences | User-facing? | Rename risk |
|---|---|---|---|
| Product name in prose (docs, comments) | ~1,200 | Yes | Low (bulk replace) |
| CLI binary name (`celilo` command) | ~100 | Yes | High (user workflows) |
| Environment variables (`CONDUCTOR_*`) | ~600 | Mixed | High (test harness) |
| OS data paths (`~/Library/.../celilo`) | ~60 | Yes | High (existing installs) |
| Package/workspace names | ~25 | Mixed | Medium |
| Directory: `apps/conductor/` | 1 top-level + refs | Internal | Medium |
| Directory: `modules/*/conductor/` | 8 modules | Internal | Deferred (separate doc) |
| Database filename (`celilo.db`) | ~30 | Indirect | Medium |
| Manifest field: `conductor_contract` | ~180 | Yes | **Critical** |
| Brand symbols (`CONDUCTOR_HOOK_BRAND`) | ~20 | No | Medium |
| Code identifiers (`conductorIntro`) | ~200 | No | Low |
| Test fixtures + test strings | ~40 | No | Low |
| Shell scripts / completions | ~50 | Yes | High |
| Terraform/Ansible templates (.tpl) | ~70 | No | Low (in paths) |

## What changes

### Phase 1: User-facing identity (do first)

These are the changes users see. They're the reason for the rename.

**1a. CLI binary name**

The wrapper script at the repo root is `./celilo`. It becomes `./celilo`.
Help text, error messages, and every `celilo <command>` reference in
prose changes to `celilo <command>`.

The global install command becomes `npm i -g @celilo/cli` (future — the
CLI package doesn't exist yet). During the transition, the old
`./celilo` wrapper can symlink to `./celilo` for backward compat.

**1b. Product name in prose**

All documentation: "Celilo" → "Celilo" in titles, descriptions,
and references. This is ~1,200 occurrences across design docs,
README files, CLAUDE.md, and code comments. Bulk find-and-replace,
then a manual pass for capitalization and context.

**1c. Shell completions**

`_celilo` completion script → `_celilo`. The install script at
`apps/conductor/completions/install-zsh-completion.sh` renames
accordingly. Users need to re-run the install script.

### Phase 2: Environment variables

All `CONDUCTOR_*` env vars become `CELILO_*`:

| Old | New |
|---|---|
| `CELILO_DB_PATH` | `CELILO_DB_PATH` |
| `CELILO_DATA_DIR` | `CELILO_DATA_DIR` |
| `CELILO_MASTER_KEY_PATH` | `CELILO_MASTER_KEY_PATH` |
| `CELILO_DEBUG` | `CELILO_DEBUG` |
| `CELILO_BUILD_OUTPUT` | `CELILO_BUILD_OUTPUT` |
| `CELILO_MODULE_DIR` | `CELILO_MODULE_DIR` |
| `CELILO_SECRET_KEY` | `CELILO_SECRET_KEY` |
| `CELILO_FIREWALL_DRY_RUN` | `CELILO_FIREWALL_DRY_RUN` |
| `CELILO_ORIGINAL_CWD` | `CELILO_ORIGINAL_CWD` |

**No backward compat.** Clean break — the old `CONDUCTOR_*` names are
not checked, not warned about, not supported. Users update their env
vars when they update the CLI. This keeps the codebase clean and
avoids a dual-path maintenance burden for a pre-1.0 project with zero
external users.

### Phase 3: OS data paths + database

Default paths change:

| Platform | Old | New |
|---|---|---|
| macOS | `~/Library/Application Support/celilo` | `~/Library/Application Support/celilo` |
| Linux | `/var/lib/celilo` | `/var/lib/celilo` |
| Dev mode | `./conductor-data` | `./celilo-data` |

Database filename: `celilo.db` → `celilo.db`.

**Migration for existing installs:** On first run of the new version,
if the old path exists and the new path doesn't, the CLI offers to
migrate:

```
Found existing data at ~/Library/Application Support/celilo.
Migrate to ~/Library/Application Support/celilo? [Y/n]
```

If yes: `mv` the directory. If no: set `CELILO_DATA_DIR` to the old
path and continue. The migration is a one-time operation.

### Phase 4: Package/workspace names + app directory

- `apps/conductor/` → `apps/celilo/`
- `apps/conductor/package.json` name: `@conductor/backend` → `@celilo/cli`
  (or just `celilo`)
- Root `package.json` workspace references updated

This is an internal refactor — no user-facing impact beyond the git
diff.

### Phase 5: Code identifiers + brand symbols

- `conductorIntro()` → `celiloIntro()`
- `conductorOutro()` → `celiloOutro()`
- Other internal variables/functions

Brand symbols:
- `CONDUCTOR_HOOK_BRAND` → `CELILO_HOOK_BRAND`
- `CONDUCTOR_CAPABILITY_FACTORY_BRAND` → `CELILO_CAPABILITY_FACTORY_BRAND`
- `Symbol.for('celilo.hook')` → `Symbol.for('celilo.hook')`
- `Symbol.for('celilo.capability-factory')` → `Symbol.for('celilo.capability-factory')`

**Breaking change for deployed modules:** Existing deployed modules have
hooks branded with `Symbol.for('celilo.hook')`. After this change,
the executor looks for `Symbol.for('celilo.hook')`. Those modules will
fail the brand check until re-imported.

**No backward compat.** Clean break — no dual-symbol checking. Modules
must be re-imported after the rename. This is a pre-1.0 project with
no external users; clean is better than gradual.

### Phase 6: Documentation sweep

Bulk replace across all `.md` files. Manual review for:
- Capitalization: "Celilo" (proper noun) → "Celilo"
- URLs and paths that embed the name
- Screenshots or diagrams (if any)
- CLAUDE.md instructions (high priority — AI assistants read this)

## What does NOT change

### `conductor_contract` manifest field

**This field MUST NOT be renamed.** It's a versioned schema identifier
that every existing module manifest declares:

```yaml
conductor_contract: "1.0"
```

Renaming it to `celilo_contract` (or anything else) would:
- Break every existing manifest in the field
- Break every `.netapp` package ever built
- Require a v2.0 contract bump just for a name change
- Force every module author to update their manifest

The field name is a historical artifact that stays forever, like how
`kubectl` still stands for "Kubernetes control" even though nobody
says "Kubernetes" when they type `kubectl`.

The Zod schema, the contract registry, and the validator continue to
use `conductor_contract` as the field name. The validator's error
messages can say "Celilo contract version" in prose but the YAML
key stays.

### `modules/*/conductor/` directory structure

Per the user's request, the rename of `modules/*/conductor/` to
`modules/*/celilo/` (or `modules/*/k1ss/hooks/`) is tracked in a
separate design doc. The current structure stays for now.

This means `conductor/types.d.ts`, `conductor/terraform/`, and
`conductor/ansible/` paths within modules are unchanged in this effort.

### Terraform/Ansible template content

Template files (`.tpl`) use Celilo variable syntax (`$self:`,
`$system:`, `$capability:`). The variable prefixes don't contain
"celilo" — they use generic terms. No changes needed inside
templates.

The directory *paths* containing templates (`modules/*/conductor/terraform/`)
stay per the deferred directory rename above.

## Implementation order

| Phase | Scope | Risk | Effort |
|---|---|---|---|
| **1** | CLI binary + prose + completions | Medium | Large (bulk + manual review) |
| **2** | Environment variables (with fallback) | Low | Medium |
| **3** | OS data paths + DB name (with migration) | Medium | Medium |
| **4** | App directory + package names | Low | Small |
| **5** | Code identifiers + brand symbols (with compat) | Medium | Medium |
| **6** | Documentation sweep | Low | Large (volume) |

Recommended: do Phases 1-6 in a single coordinated commit (or a
small series) to avoid an inconsistent half-renamed state. The
backward-compat shims (env var fallback, brand symbol compat, data dir
migration) make this safe even if some users are on the old version.

## Testing strategy

- After Phase 2: all existing tests pass because env var fallback
  reads `CONDUCTOR_*` when `CELILO_*` isn't set. Integration tests that
  set `CELILO_DB_PATH` continue to work. Gradually update test
  harness to use the new names.
- After Phase 3: unit tests for the migration prompt. Integration test
  that creates data at the old path and verifies the migration offer.
- After Phase 5: tests for the dual-brand-symbol compat in
  `isCompiledHook` and `isCompiledCapabilityFactory`.
- After Phase 6: grep for stale "celilo" references (excluding
  `conductor_contract` and `modules/*/conductor/`).

## Resolved questions

1. **Transition timeline for backward compat shims:** None. No backward
   compat at all. Clean break. Pre-1.0 project with zero external users.

2. **GitHub repository name:** Out of scope. Don't worry about it.

3. **The `./celilo` wrapper script at repo root:** Rename to
   `./celilo`. Add a one-line `./celilo` stub that prints "renamed
   to celilo" and exits 1 so users who muscle-memory the old name get
   a clear redirect.