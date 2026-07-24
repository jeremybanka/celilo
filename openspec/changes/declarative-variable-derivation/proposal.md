## Why

As modules grew more sophisticated they needed to derive config variables from system config,
other module variables, and capability data. That derivation logic was leaking into Celilo
core (`buildResolutionContext()` in `context.ts` — e.g. an `autoDeriveVpsVariables()` that
existed only for dns-external), violating the bright-line rule: **Celilo orchestrates modules
but never contains module-specific business logic.** Twenty modules would mean twenty special
cases in core.

The fix is declarative `derive_from` templates in the module manifest: a module states how a
variable is derived (`$system:key`, `{other_var}`, `$capability:name.path`, plain-text
interpolation) and core resolves it generically.

Already shipped: `variables/declarative-derivation.ts` (`resolveDeclarativeDerivation`,
`applyDeclarativeDerivations`), the `derive_from` / `source` fields in the manifest schema,
`source`-vs-`derive_from` prefix validation in `manifest/validate.ts`, and unit tests. This
change scopes the **unshipped remainder** to reach the design's success criteria: the
author-facing debuggability surface (`module config show-derived`) and confirming the
bright-line result (no module-specific derivation code remains in core; dns-external derives
from a minimal user config).

Overlaps with `derived-value-recomputation` — that change decides whether derivation *results*
are persisted; this change owns the `derive_from` *mechanism* and its author-facing surface.

## What Changes

- Add `celilo module config show-derived <module>`: shows each derived variable, its
  `derive_from` template, the resolved sources, and the final value, so authors can debug
  derivations step by step.
- Confirm/remove any residual module-specific derivation code in `variables/context.ts` so
  core contains no per-module logic.
- dns-external declares its derivations (`primary_domain`, `vps_hostname`) via `derive_from`
  and requires only `vps_ip` as user input; test fixtures and golden files reflect the
  minimal config.

## Capabilities

### New Capabilities
- `declarative-variable-derivation`: manifest-declared `derive_from` variable derivation and
  its author-facing debug surface.

### Modified Capabilities
<!-- none -->

## Impact

- `apps/celilo/src/cli/commands/module-config.ts` (or a new `module-config-show-derived.ts`) — the `show-derived` subcommand.
- `apps/celilo/src/cli/completion.ts` + completion tests — register the new subcommand.
- `apps/celilo/src/variables/context.ts` — ensure no residual module-specific derivation helpers.
- `modules/dns-external/manifest.yml` + `test-fixtures/` + golden files — minimal-config derivation.
