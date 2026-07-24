## 1. show-derived debug command

- [ ] 1.1 Add `celilo module config show-derived <module>` that builds the resolution context and prints each derived variable
- [ ] 1.2 For each derived variable show: `derive_from` template, resolved source values, and final value
- [ ] 1.3 Register the subcommand in `cli/completion.ts` and run `bun run test:completion`

## 2. Confirm bright-line result in core

- [ ] 2.1 Grep `variables/context.ts` for any remaining module-specific derivation helper (e.g. `autoDeriveVpsVariables`); remove any that exist
- [ ] 2.2 Verify all derivation flows through the generic `applyDeclarativeDerivations()`

## 3. dns-external minimal config

- [ ] 3.1 Ensure `modules/dns-external/manifest.yml` derives `primary_domain` and `vps_hostname` via `derive_from`, requiring only `vps_ip`
- [ ] 3.2 Simplify `test-fixtures/test-values.yml` to specify only `vps_ip`
- [ ] 3.3 Regenerate golden files (`UPDATE_GOLDEN=true`) and confirm derived values appear

## 4. Verify

- [ ] 4.1 `bun test && bun run test:integration`
- [ ] 4.2 `celilo module config show-derived dns-external` shows the derivation steps
