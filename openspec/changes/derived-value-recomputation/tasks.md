## 1. Schema and migration

- [ ] 1.1 Add `source` column to `module_configs` in `db/schema.ts` (nullable, default `'user'`)
- [ ] 1.2 Write the migration; tag existing derived rows (`capability`/`infrastructure`) with their source on next deploy

## 2. Compute-on-demand

- [ ] 2.1 In `variables/context.ts`, always run `applyDeclarativeDerivations()` for all derivable variables
- [ ] 2.2 Remove the derived-value persistence block (the `isNew || isChanged` upsert loop) so derived values are no longer written to `module_configs`
- [ ] 2.3 Confirm the resolution context still carries the full merged config for template generation

## 3. CLI surface

- [ ] 3.1 `module config get` — show derived values in a clearly-labeled separate section (or a `--resolved` view)
- [ ] 3.2 `module config set` — reject setting a non-`user` (derived) variable with an actionable error
- [ ] 3.3 `module status` — show user config and current derived values distinctly

## 4. Verify

- [ ] 4.1 `bun test && bun run test:integration`
- [ ] 4.2 Regression: change an upstream capability provider's data, redeploy consumer, assert the derived value reflects the new upstream value with no manual re-derive
- [ ] 4.3 Assert `module config set <m> <derived-var>` is rejected
