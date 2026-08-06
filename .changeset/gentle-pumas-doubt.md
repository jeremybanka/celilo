---
'@celilo/capabilities': patch
'@celilo/cli-display': patch
'@celilo/visualizer': patch
'@celilo/event-bus': patch
'@celilo/cli': patch
'@celilo/mcp': patch
'@celilo/e2e': patch
---

Lint and typecheck every directory that ships code, not just the two apps
(celilo#582).

CI's biome and tsc gates named `apps/celilo` and `apps/wellspring` by hand, so
`packages/*` — the code that runs on the fleet — was never inspected by either.
This clears the ~290 lint violations and 17 type errors that accumulated there
and adds a whole-repo gate so the next one fails its own PR.

Behaviour changes worth naming:

- `@celilo/capabilities` test files were never typechecked at all (`tsconfig`
  lacked `bun-types`, so every `bun:test` import was an unresolved module). They
  are now.
- `@celilo/capabilities` `caddyfile.test.ts` matched on `[^]*?` — a negated
  *empty* character class, which matches anything — now `[\s\S]*?`.
- `@celilo/event-bus` `subscribe()` throws if the row it just wrote cannot be
  read back, instead of returning a non-null-asserted value.
- `@celilo/cli`'s module-types generator emits `Record<string, never>` for a
  module with no config surface (`= {}` means "any non-nullish value", the
  opposite), and no longer emits trailing whitespace that made a formatter run
  turn `celilo module types check` red.

Everything else is formatting and lint-rule compliance.
