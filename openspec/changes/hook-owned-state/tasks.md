## 1. Audit — finish establishing the blast radius

Done during design (recorded in `design.md` "Known consumers"): `caddy.public_ip`,
`lunacycle.smoketest_bot_token`, `generic-cpanel-hosting-provider.bootstrap_passwords`.
Lunacycle has no `validate_config` / `container_created`.

- [ ] 1.1 Sweep the remaining in-repo modules for hooks that return a record from `validate_config` / `on_install` / `container_created`. Record module, hook, keys, whether each key is declared, and — for each — whether the value is SENSITIVE (→ `secrets.declares`) or not (→ `source: hook`).
- [ ] 1.2 Classify each returning hook: needs all-or-nothing (`transaction()`) or incremental (`set`). Drives 3.3.
- [ ] 1.3 Confirm the config-only `on_install` gap empirically — deploy a systemless module that returns a value against a test DB and show the row is absent. This is the regression evidence for 4.2.

## 2. Schema and manifest surface

- [ ] 2.1 Add `hook` to the variable `source` enum in `apps/celilo/src/manifest/schema.ts` and `schemas/module-manifest.schema.json`; run `bun run check:schema`.
- [ ] 2.2 Add the `source` column to `module_configs` (drizzle migration). **Coordinate with `derived-value-recomputation`** (design.md D7) — one column, both changes; whichever lands first owns the migration.
- [ ] 2.3 Config interview: never prompt for `source: hook` (mirror how `infrastructure` is skipped in `deploy-validation.ts:423-431`).
- [ ] 2.4 `module-config.ts`: reject `celilo module config set` for `source: hook`, and widen the existing `infrastructure`-only guard (`:82`) to `capability` and `system` too — today those silently revert (design.md D6).
- [ ] 2.5 Unit tests for 2.3 / 2.4, including the `authentik auth_url` case that currently reports false success.

## 3. The accessor

- [ ] 3.1 Define `HookStore` (`get` / `set` / `delete` / `transaction`) in `packages/capabilities/src/types.ts`; export from `index.ts`.
- [ ] 3.2 Implement two instances over `(db, moduleId, manifest, masterKey)`: `secrets` (validated against `secrets.declares`, encrypted via `encryptSecret`/`decryptSecret`) and `config` (validated against `variables.owns` where `source: hook`, plaintext via `upsertModuleConfig`). `set` upserts on `(moduleId, name)`; `delete` removes the row.
- [ ] 3.3 `transaction(fn)` — buffer, commit via `db.transaction` on success, discard on throw (design.md D4).
- [ ] 3.4 Undeclared name on `set`/`delete` throws, naming the module and the declared set. ERROR, not warning (design.md D2).
- [ ] 3.5 Inject both in `hooks/executor.ts` so every hook on every path receives them.
- [ ] 3.6 Make reads strictly `get(name)` — remove the map-like surface from `HookContext` (design.md D6).
- [ ] 3.7 Unit tests: round-trip both stores, undeclared throws, transaction commits/discards, delete of an absent name is a no-op, a `source: hook` name is NOT writable via `context.secrets` and vice versa.

## 4. Remove the return-value channel

- [ ] 4.1 Delete `SecretCapturingHookOutput` from `packages/capabilities/src/contracts.ts` and narrow `ContractV1HookOutputs` for the three hooks. Do this FIRST so `tsc` enumerates every stale returner (Rule 3.9 / design.md D5).
- [ ] 4.2 Fix every resulting compile error by migrating to the accessor — no `outputs ?? context.secrets` fallback, no deprecation window.
- [ ] 4.3 Apply the transactional form where 1.2 flagged it.
- [ ] 4.4 Replace the `container_created` provider-write (`module-deploy.ts:1067`) with a named `recordProviderSecret(db, providerModuleId, name, value)` (design.md D3) — framework-owned, NOT reachable from a hook.
- [ ] 4.5 Delete the three capture blocks (`module-deploy.ts:613`, `:1067`, `:1273`).

## 5. Migrate the consumers

- [ ] 5.1 **caddy**: declare `public_ip` as `variables.owns` with `source: hook`; migrate `setup-network.ts:396` to `context.config.set`; move the read at `capability-loader.ts:341-345` from `providerSecrets` to config. Bump `manifest.yml#version`. Verify a route on a NEW hostname still gets its public A record (this is the #328 path).
- [ ] 5.2 **generic-cpanel-hosting-provider**: move bootstrap from `validate_config` to `on_install`; clear the used password with `context.secrets.set`/`delete`. Update manifest `hooks:`, bump version, update unit tests and README.
- [ ] 5.3 **lunacycle** (out-of-repo, `~/hobby/lunacycle`): declare `smoketest_bot_token` in `secrets.declares`; migrate the write at `celilo/scripts/setup-web.ts:209-228`; migrate the two map-style reads (`setup-web.ts:176`, `health-check.ts:127`) and the `Record<string, string>` declarations (`setup-web.ts:42`, `health-check.ts:34`); update the pinned test (`setup-web.test.ts:360`) and the test doubles. Verify `celilo/scripts/smoke-handler.ts:49-54` still resolves the token — it throws hard if absent.
- [ ] 5.4 Decide and apply the `celilo_contract` bump (design.md D5 argues major, since a live out-of-repo consumer breaks).

## 6. Docs, validation, release

- [ ] 6.1 Hook-authoring guidance (`reference/MODULE_DEVELOPMENT_GUIDE.md`, `MODULE_PRIMITIVES.md`): a hook persists state via `context.secrets` / `context.config`; a returned record is NOT persisted; sensitivity decides the store.
- [ ] 6.2 Update `apps/celilo/CELILO_SUBSYSTEMS.md` (hook context surface, the `hook` variable source) and `GLOSSARY.md` (hook-discovered state vs derived vs operator intent).
- [ ] 6.3 Sync the `module-lifecycle` spec delta.
- [ ] 6.4 Recurrence gate: a lint rule or test asserting no code path persists hook return values — so a fifth capture site cannot be reintroduced.
- [ ] 6.5 `bunx tsc --noEmit` + `bunx biome check` clean; `bun test` green; `bun run check:modules` clean.
- [ ] 6.6 `cele2e run external-web-publish` (exercises the bootstrap) plus a caddy suite covering a new-hostname route (exercises the `public_ip` move) and, if feasible, a `container_created` provider write.
- [ ] 6.7 Changeset for `@celilo/capabilities` + `@celilo/cli`; module changes are `manifest.yml` bumps. Lunacycle releases from its own repo.
