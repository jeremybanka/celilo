## Status

**~40% done (2/5 implementation tasks; 1 partial: §1.1).** Archive candidate: **NO**.
The bright-line result (Section 2) IS achieved — the generic `derive_from`
mechanism is shipped and no module-specific derivation helper remains in core
(8 active modules declare their own `derive_from`). The one genuine gap is the
author-facing debug surface: `module show-config` builds the resolution context
and shows derived *final* values grouped, but the spec's `show-derived` (template +
resolved-source breakdown per variable) was never built.
(**Trimmed:** the Section-3 `dns-external` tasks were dropped as obsolete — that
module is archived to `modules/archive/dns-external/`, so the bright-line
demonstration now lives across the 8 active modules instead.)
Evidence:
- generic derivation in core, no per-module helper: `apps/celilo/src/variables/context.ts:642` (only generic `applyDeclarativeDerivations`); 8 manifests use `derive_from`.
- no `show-derived` command (grep clean); adjacent `module show-config` shows derived final values only: `apps/celilo/src/cli/commands/module-show.ts:52-93`.
- `modules/dns-external/` archived to `modules/archive/dns-external/` (its manifest still carries the `derive_from` templates at `manifest.yml:60-75`).

**Capabilities touched:** `declarative-variable-derivation`

## 1. show-derived debug command

- [ ] 1.1 Add `celilo module config show-derived <module>` — PARTIAL. No `show-derived` command exists, but `module show-config` (`apps/celilo/src/cli/commands/module-show.ts:15-104`) builds the resolution context and prints each derived variable under an "Auto-Derived Configuration" section.
  - [x] shows each derived variable + its final resolved value — `module-show.ts:52-93`.
  - [ ] a dedicated `show-derived` command (as named in the spec).
- [ ] 1.2 Show `derive_from` template, resolved sources, final value — NOT DONE. `show-config` shows only the final value; it does not print the `derive_from` template or the intermediate resolved-source values the spec requires for step-by-step debugging.
- [ ] 1.3 Register subcommand in `cli/completion.ts` + `test:completion` — not found (no command to register).

## 2. Confirm bright-line result in core

- [x] 2.1 Remove any module-specific derivation helper (e.g. `autoDeriveVpsVariables`) — done: no such helper exists in `variables/context.ts` (the only `autoDerive*` is the generic `autoDeriveInventoryVariables`; no `autoDeriveVpsVariables`, no `dns-external` special-case).
- [x] 2.2 Verify all derivation flows through generic `applyDeclarativeDerivations()` — done: `context.ts:642` is the single derivation call; `derive_from` used generically by 8 modules (authentik, forgejo, forgejo-builder, forgejo-runner, celilo-registry, iptables, knot-unbound-internal, technitium).

## 3. Verify

- [ ] 3.1 `bun test && bun run test:integration` — (manual/runtime — not verified here); `variables/declarative-derivation.test.ts` covers the mechanism.

<!-- Dropped as obsolete: the dns-external minimal-config tasks (manifest derives
     primary_domain/vps_hostname from vps_ip; simplify test-values; regenerate goldens) and the
     `show-derived dns-external` verify step — that module is archived to modules/archive/. -->

