# Derived Values and Database Storage

## Context

Conductor currently stores derived configuration values (capability-sourced, infrastructure-sourced, system-derived) in the `module_configs` database table alongside user-provided values. This conflates two categories of data with fundamentally different lifecycles:

1. **User-provided values** — set once by the user, persist until explicitly changed
2. **Derived values** — computed from upstream data (capabilities, system config, infrastructure), should reflect the current state of their source

When a derived value is stored in the DB, it becomes a stale snapshot. If the upstream data changes (e.g., a capability provider is redeployed, system config is updated, infrastructure moves), the derived value remains frozen at its old value until something triggers re-derivation.

### The Bug That Exposed This

The authentik module declares capability data containing a nested variable reference:

```yaml
# authentik manifest
provides:
  capabilities:
    - name: idp
      data:
        auth_url: "https://auth.${system:primary_domain}"
```

The lunacycle module derives from this:

```yaml
# lunacycle manifest
variables:
  declares:
    - name: authentik_base_url
      source: capability
      derive_from: "$capability:idp.auth_url"
```

Two bugs combined:
1. **Resolution bug** (fixed): Nested `$system:` references inside capability values weren't resolved because substitution was single-pass
2. **Staleness bug** (patched): The incorrectly-resolved value was stored in the DB and never re-derived because the persistence layer skipped values that already existed

The immediate fix was:
- Make substitution iterative (loop until stable)
- Always re-derive capability/infrastructure-sourced values, even if a value already exists

But the deeper question is: **should derived values be stored in the DB at all?**

## Current Architecture

### How Derived Values Flow

```
manifest.yml (derive_from)
    ↓
buildResolutionContext() in context.ts
    ↓
applyDeclarativeDerivations() — resolves templates
    ↓
Persist to module_configs table   ←── HERE: snapshot stored
    ↓
generateTemplates() uses stored values
    ↓
Ansible host_vars, Terraform tfvars, etc.
```

### Where Derived Values Are Stored

The `module_configs` table has no distinction between user-provided and derived values:

```
| moduleId  | key                 | value                                        |
|-----------|---------------------|----------------------------------------------|
| lunacycle | hostname            | lunacycle            (user-provided)           |
| lunacycle | app_port            | 3000                 (user-provided)           |
| lunacycle | authentik_base_url  | https://auth.example.net (derived)           |
| lunacycle | container_ip        | 10.0.20.11/24        (infrastructure-derived)  |
```

### Current Mitigation

After the fix, `applyDeclarativeDerivations` checks `variable.source` and re-derives values with `source: capability` or `source: infrastructure` on every resolution context build. The persistence layer in `context.ts` also updates the DB when a re-derived value differs from the stored one.

This works but is fragile — it requires every code path to correctly identify which values should be refreshed.

## Problems With Storing Derived Values

### 1. Staleness Is the Default

A stored derived value is correct at the moment it's written. Any of these can invalidate it:
- System config changes (`conductor system config set ...`)
- Capability provider redeployed with different data
- Infrastructure changes (IP reallocation, node migration)
- Module re-import with different manifest

The current system requires explicit code to detect and refresh stale values. Missing a case means silent bugs.

### 2. Source Ambiguity

Without schema-level distinction, code cannot reliably determine whether a value in `module_configs` was user-provided or derived. The `source` field exists in the manifest but not in the DB row. This means:
- Config display (`module config get`) shows derived values as if the user set them
- Users might manually override a derived value, then wonder why it reverts on deploy
- Deletion of a derived value leaves no trace that it should be re-derived

### 3. Ordering Dependencies

Derived values can depend on other derived values (chain derivation). The current system resolves in manifest declaration order, which works but is implicit. If a derived value is stored from a previous run, it may short-circuit a chain that should be re-evaluated.

## Proposed Design

### Option A: Compute-On-Demand (Recommended)

Never store derived values in `module_configs`. Instead, compute them fresh each time `buildResolutionContext()` runs.

**Changes:**
- `applyDeclarativeDerivations()` always runs for all derivable variables
- Remove the persistence block in `context.ts` for derived values
- Add a `source` column to `module_configs` to distinguish user-provided values (if we keep any derived values for caching/debugging)
- The resolution context is the single source of truth; the DB stores only user intent

**Pros:**
- Derived values are always fresh
- No staleness bugs possible
- Cleaner separation of concerns
- Simpler mental model: DB = user config, context = full config

**Cons:**
- Slightly more computation on each deploy (negligible — derivation is fast)
- `module config get` would need to build a resolution context to show derived values (or only show user-provided values)
- Debugging: harder to inspect "what value was used last deploy" without logs

<!-- COMMENT
Yes; this is the way.
-->

### Option B: Store With Metadata

Keep storing derived values but add metadata to distinguish them.

**Changes:**
- Add `source` column to `module_configs`: `'user' | 'derived' | 'infrastructure'`
- Add `derive_from` column to record the derivation template
- Always re-derive values where `source != 'user'`
- Show source in `module config get` output

**Pros:**
- Values are inspectable in the DB
- Easy to see what was computed and from what
- Backwards compatible

**Cons:**
- Still requires re-derivation logic to avoid staleness
- More complex schema
- Two sources of truth (manifest `derive_from` and DB `derive_from`)

### Option C: Hybrid — Cache With TTL

Store derived values as a cache with a generation counter. Each deploy increments the counter; cached values from previous generations are re-derived.

**Pros:**
- Fast repeated access within a single deploy
- Stale values automatically expire

**Cons:**
- Most complex to implement
- Generation tracking adds schema complexity
- Overkill for the current scale

## Recommendation

**Option A (Compute-On-Demand)** is the cleanest path forward. Derivation is cheap, the number of derived variables per module is small (typically 2-5), and eliminating an entire class of staleness bugs is worth the minor cost of re-computation.

### Migration Path

1. Add `source` column to `module_configs` (nullable, defaults to `'user'`)
2. During the next deploy of each module, tag existing derived values with their source
3. Change `buildResolutionContext()` to ignore stored derived values and always recompute
4. Optionally: stop persisting derived values entirely (or keep for debugging with a `derived_` prefix)

### Impact on CLI Commands

- `module config get` — show derived values in a separate section, clearly labeled
- `module config set` — only allow setting user-sourced variables; reject attempts to set derived values with a clear error message
- `module status` — show both user config and current derived values

## Critical Files

- `apps/conductor/src/variables/context.ts` — builds resolution context, persists derived values
- `apps/conductor/src/variables/declarative-derivation.ts` — resolves `derive_from` templates
- `apps/conductor/src/db/schema.ts` — `module_configs` table definition
- `apps/conductor/src/templates/generator.ts` — consumes resolution context for template generation

## Open Questions

1. Should `module config get` require building a full resolution context to show derived values, or is it acceptable to only show user-provided values?
2. Should there be a `module config get --resolved` flag that shows the full picture including derivations?
3. How should the system handle a user who manually sets a value that would normally be derived? Should it warn? Prevent it? Allow it as an override?
