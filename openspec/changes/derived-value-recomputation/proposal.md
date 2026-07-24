## Why

Celilo stores derived configuration values (capability-sourced, infrastructure-sourced,
system-derived) in the `module_configs` table alongside user-provided values. These two
categories have different lifecycles: user values are set once and persist; derived values
must reflect the *current* state of their upstream source. A stored derived value is a stale
snapshot — when the upstream changes (a capability provider is redeployed, `system config`
is updated, infrastructure moves), the frozen value silently diverges from reality.

Already shipped: the resolution bug (single-pass substitution not resolving nested
`$system:` references inside capability values) and the immediate staleness patch
(`applyDeclarativeDerivations` re-derives `source: capability | infrastructure` variables on
every context build, and `context.ts` upserts when a re-derived value differs). That patch is
fragile — every code path must correctly identify which values to refresh, and
`module_configs` has no schema-level way to tell a derived row from a user row.

This change scopes the **unshipped remainder**: adopt Option A (compute-on-demand) so the DB
stores only user intent and derived values are recomputed fresh each build, eliminating the
staleness class entirely.

Overlaps with `declarative-variable-derivation` — both touch
`variables/declarative-derivation.ts` and the persistence block in `variables/context.ts`.
That change owns the `derive_from` template mechanism; this change owns whether the *results*
of derivation are persisted.

## What Changes

- `buildResolutionContext()` SHALL always recompute derived values and SHALL NOT persist them
  to `module_configs` — the resolution context becomes the single source of truth; the DB
  stores only user-provided config.
- A `source` column is added to `module_configs` to distinguish `user` values from any
  retained derived/infrastructure rows, so readers can tell them apart.
- `module config get` SHALL show derived values in a clearly-labeled separate section (or via
  a `--resolved` view), never as if the user set them.
- `module config set` SHALL reject attempts to set a derived (non-`user`) variable with an
  actionable error.
- The current re-derive-and-upsert logic in `context.ts` is removed (superseded by
  always-recompute).

## Capabilities

### New Capabilities
- `module-config-derivation`: how derived module-config values are computed, stored (or not),
  and distinguished from user-provided config.

### Modified Capabilities
<!-- none: no existing spec requirement renamed; net-new capability -->

## Impact

- `apps/celilo/src/variables/context.ts` — remove the derived-value persistence block; always recompute.
- `apps/celilo/src/variables/declarative-derivation.ts` — unchanged mechanism; results no longer persisted.
- `apps/celilo/src/db/schema.ts` — add `source` column to `module_configs` (nullable, defaults `user`).
- `apps/celilo/src/cli/commands/module-config.ts` — labeled derived section in `get`; reject `set` on derived vars.
- Migration: add the column; tag existing derived rows on next deploy.
