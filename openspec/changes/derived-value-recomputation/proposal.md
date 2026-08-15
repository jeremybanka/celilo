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

- `apps/celilo/src/hooks/load-hook-config.ts` — **route hook and capability config through the
  resolution context.** THIS IS A PREREQUISITE, NOT A DETAIL. `loadHookConfigMap` reads
  `module_configs` directly and nothing else, and it is how EVERY hook and EVERY capability
  factory receives its config. Drop the persistence without changing this reader and every
  derived value disappears from every hook and every capability at once — not one variable,
  all of them, every module. Discovered 2026-08-14 while diagnosing a live outage whose cause
  was ONE derived value missing from that table (see the field note below); shipping this
  change without this line would reproduce that failure fleet-wide.
- `apps/celilo/src/variables/context.ts` — remove the derived-value persistence block; always recompute.
- `apps/celilo/src/variables/declarative-derivation.ts` — unchanged mechanism; results no longer persisted.
- `apps/celilo/src/db/schema.ts` — add `source` column to `module_configs` (nullable, defaults `user`).
- `apps/celilo/src/cli/commands/module-config.ts` — labeled derived section in `get`; reject `set` on derived vars.
- Migration: add the column; tag existing derived rows on next deploy.

---

## Field audit — 2026-07-29

Recorded from a live audit of celilo-mgr (16 modules) done while designing
`openspec/changes/hook-owned-state`. Kept here so the evidence isn't lost.

**Zero drift today, and the migration is currently tiny.** Every persisted
`source: system` derived row on the live install matches current system config
exactly:

| module | key | stored | system |
|---|---|---|---|
| technitium | `dmz_subnet` / `app_subnet` / `secure_subnet` | `10.0.10.0/24` / `10.0.20.0/24` / `10.0.30.0/24` | identical |
| technitium | `internal_subnet` / `secure_mgmt_subnet` | `192.168.0.0/24` / `10.0.120.0/24` | identical |
| technitium | `dmz_gateway` / `app_gateway` / `secure_gateway` | `.1` each | identical |
| technitium | `vpn_subnet` | absent | absent (`network.vpn.subnet` unset — VPN zone still a proposal) |

`technitium` is the ONLY deployed module holding frozen `source: system` rows —
nine of them, all correct. So the destructive migration ("delete every
`module_configs` row whose key matches a `derive_from` variable of a non-`user`
source") is a no-op *today* and gets riskier the longer it waits: the bug is
latent, not active, and the first person to renumber a subnet activates it
silently.

**The frozen-value mechanism, traced.** For `source: system`, the stored value is
never refreshed: `declarative-derivation.ts:164` re-derives only `capability` and
`infrastructure` sources, and `context.ts:661` upserts on change only for those
same two. Once a row exists, `context.ts:217` seeds `selfConfig` from it and
`declarative-derivation.ts:169` skips derivation entirely. Nothing clears it.

**Dropping the write may not need the `source` column after all.** `selfConfig`
is seeded from `module_configs` *before* derivation runs, so an operator-written
row still wins without any schema help. The column's real job is
disambiguating rows *already in the database* — which, per the audit above, is
nine known-correct rows on one module. A destructive migration removes the
ambiguity outright and makes "a row exists" mean operator intent by construction.
Worth weighing against this proposal's schema-first sequencing. (If the column IS
added, coordinate: `hook-owned-state` needs the same column for `source: hook` —
see its design.md D7. One column, both changes.)

**Two adjacent defects found in the same audit**, both independent of the
persistence question:

1. `generator.ts:919-946` was dead code — a second, competing insert-only
   persistence block that could never fire because `buildResolutionContext`
   (called at `generator.ts:848`) had already written the row at `context.ts:683`.
   Removal is on branch `chore/remove-dead-derived-persistence` (separate PR, no
   behavior change); once merged, the single write lives only in `context.ts`.
2. `module-config.ts:82` rejects `celilo module config set` only for
   `source: infrastructure`. Setting a `capability`- or `system`-sourced value
   **reports success**, writes the row, and is then silently reverted on the next
   deploy (`capability` re-derives unconditionally). celilo#138 (operator-set infra config is silently overridden at deploy) fixed this class for
   `infrastructure` and stopped one source short. Concretely:
   `celilo module config set authentik auth_url …` looks like it worked and does
   not. This proposal's "reject `set` on derived vars" task covers it; noting the
   live footgun so it isn't deferred.

**Is there ever a good reason to let an operator pin a derived value?** No
example survived review. A derived value computes the right answer from a single
source of truth; if the answer is wrong, the source is wrong, and fixing the
source fixes every consumer at once while pinning one module hides the
divergence. celilo already agrees for half its sources — `capability` and
`infrastructure` re-derive unconditionally. The `system`/`user` carve-out is an
inconsistency, not a principle.

---

## Field note — 2026-08-14: the failure this change prevents, and the one it could cause

A live outage traced to exactly the class this change closes, plus the trap that closing it
carelessly would open.

**What happened.** `technitium` builds its split-horizon DNS views from per-zone config
variables. `vpn_subnet` (`source: system`, `derive_from: $system:network.control-plane-vpn.subnet`)
was absent from `module_configs`, though the system key was set on the fleet at
`10.255.255.0/24` and the manifest declared the derive correctly. It stayed absent through a
full, successful regenerate and deploy. Being `required: false`, deploy-validation skipped it
without comment.

The consequence was not a degraded answer. Technitium's split-horizon app matches a query's
source address against explicit CIDRs plus a `public` group — and `public` means *publicly
routable*, deliberately not `private`, because `private` shadowed the more-specific 10.x zone
CIDRs. An RFC 1918 source with no explicit entry therefore matched NOTHING and got
NOERROR/0-records. Names fell through to public DNS, which answers with the WAN address, which
cannot hairpin from inside. The operator experienced it as "I cannot reach the forge", two hops
from the cause, with every service healthy.

**Why it argues for this change.** The value was correct at every layer except the one that
stores it. Compute-on-demand removes the store from the path.

**Why it argues for the `load-hook-config.ts` scope line above.** The consumer here was a
capability factory, which gets its config from `loadHookConfigMap` — a direct read of
`module_configs`. Under compute-on-demand that table stops carrying derived values. If the
hook/capability path is not moved onto the resolution context in the same change, every module
loses every derived value simultaneously, and the observed symptom of one missing value was a
DNS blackhole for an entire client population.
