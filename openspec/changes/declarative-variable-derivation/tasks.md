## Status

**~60% done (5/8 tasks; 1 partial: §1.1).** Archive candidate: **NO**.
The bright-line result (Section 2) IS achieved — the generic `derive_from`
mechanism is shipped and no module-specific derivation helper remains in core.
Section 3's dns-external work is **DONE (superseded)**: that module is archived
(external DNS reorganized into `namecheap`/internal resolvers) and 8 active
modules now declare their own `derive_from`, so the bright-line demonstration
intent is met by other means. The one genuine gap is the author-facing debug
surface: `module show-config` builds the resolution context and shows derived
final values grouped, but the spec's `show-derived` (template + resolved-source
breakdown per variable) was never built.
Evidence:
- generic derivation in core, no per-module helper: `apps/celilo/src/variables/context.ts:642` (only generic `applyDeclarativeDerivations`); 8 manifests use `derive_from`.
- no `show-derived` command (grep clean); adjacent `module show-config` shows derived final values only: `apps/celilo/src/cli/commands/module-show.ts:52-93`.
- `modules/dns-external/` archived to `modules/archive/dns-external/` (its manifest still carries the `derive_from` templates at `manifest.yml:60-75`).

## 1. show-derived debug command

- [ ] 1.1 Add `celilo module config show-derived <module>` — PARTIAL. No `show-derived` command exists, but `module show-config` (`apps/celilo/src/cli/commands/module-show.ts:15-104`) builds the resolution context and prints each derived variable under an "Auto-Derived Configuration" section.
  - [x] shows each derived variable + its final resolved value — `module-show.ts:52-93`.
  - [ ] a dedicated `show-derived` command (as named in the spec).
- [ ] 1.2 Show `derive_from` template, resolved sources, final value — NOT DONE. `show-config` shows only the final value; it does not print the `derive_from` template or the intermediate resolved-source values the spec requires for step-by-step debugging.
- [ ] 1.3 Register subcommand in `cli/completion.ts` + `test:completion` — not found (no command to register).

## 2. Confirm bright-line result in core

- [x] 2.1 Remove any module-specific derivation helper (e.g. `autoDeriveVpsVariables`) — done: no such helper exists in `variables/context.ts` (the only `autoDerive*` is the generic `autoDeriveInventoryVariables`; no `autoDeriveVpsVariables`, no `dns-external` special-case).
- [x] 2.2 Verify all derivation flows through generic `applyDeclarativeDerivations()` — done: `context.ts:642` is the single derivation call; `derive_from` used generically by 8 modules (authentik, forgejo, forgejo-builder, forgejo-runner, celilo-registry, iptables, knot-unbound-internal, technitium).

## 3. dns-external minimal config

- [x] 3.1 dns-external manifest derives `primary_domain`/`vps_hostname` from `vps_ip` — DONE (superseded): the archived `modules/archive/dns-external/manifest.yml:60-75` carries exactly those `derive_from` templates (`primary_domain: "$system:primary_domain"`, `vps_hostname: "{hostname}.{primary_domain}"`). The module was retired (external DNS → `namecheap`); the bright-line demonstration now lives across 8 active modules using `derive_from`.
- [x] 3.2 Simplify `test-fixtures/test-values.yml` to only `vps_ip` — DONE (superseded): module archived, no active fixture to maintain.
- [x] 3.3 Regenerate golden files, confirm derived values appear — DONE (superseded): module archived, no active golden set.

## 4. Verify

- [ ] 4.1 `bun test && bun run test:integration` — (manual/runtime — not verified here); `variables/declarative-derivation.test.ts` covers the mechanism.
- [ ] 4.2 `celilo module config show-derived dns-external` shows derivation steps — NOT DONE (command absent, module obsolete).
