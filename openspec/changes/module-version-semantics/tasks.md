## Status

**~60% done (8/13 implementation tasks; 3 partial, 2 not-done).** Archive candidate: **NO**.
Evidence: `apps/celilo/src/manifest/schema.ts:461` (`version_source`); `apps/celilo/src/cli/commands/module-version.ts` + `module-check.ts`; `apps/celilo/src/services/deploy-posture.ts:84`. Gap: pin-resolver stamping/drift is a no-op, no module has migrated to `pin`/`changeset`.

**Capabilities touched:** `module-version-semantics`

## 1. Manifest schema

- [x] 1.1 Add optional `version_source` (`kind: pin | changeset | recipe`, `resolver` path) — done: `apps/celilo/src/manifest/schema.ts:461-468` (strict object, `kind` enum, optional `resolver`)
- [x] 1.2 Default unmigrated modules to `recipe` — done: schema comment `schema.ts:457-459`; consumers default via `?? 'recipe'` (`apps/celilo/src/cli/commands/module-version.ts:69`, `git-hygiene.ts` branch)

## 2. Stamp + check verbs

- [x] 2.1a `celilo module version` for `changeset` kind stamps `manifest.yml#version` + CHANGELOG — done: `apps/celilo/src/cli/commands/module-version.ts:116-154`, dispatched `apps/celilo/src/cli/index.ts:1470`
- [ ] 2.1b `pin`-kind resolver stamping — NOT-DONE: `module-version.ts:74-79` returns a no-op-with-notice ("resolver-based stamping not yet implemented (manifest version is the payload; +N is the recipe revision, celilo#218)")
- [x] 2.2a `celilo module check` verb exists, runs the module-validator checkers — done: `apps/celilo/src/cli/commands/module-check.ts:127-158`, dispatched `apps/celilo/src/cli/index.ts:1576`
- [ ] 2.2b Actual drift check (pin: manifest ≠ resolved pin; changeset: pending changesets would change version) — NOT-DONE: `git-hygiene.ts:97-106` marks pin/changeset `ok` WITHOUT running any resolver or scanning `.changeset/`; no drift is computed
- [x] 2.3 Replace `checkModuleStale` source-after-manifest heuristic — DONE (superseded): `checkModuleStale` is retained for `recipe`/unset (`git-hygiene.ts:109`), and the stale gate is skipped for `changeset`/`pin` kinds (`git-hygiene.ts:87-107`). Note: the *replacement* drift check for `pin` (see 2.2b) is not yet wired, so the gate is skipped rather than replaced.
- [ ] 2.4a Register `check` in completion — done: `apps/celilo/src/cli/completion.ts:157` module-subcommand list includes `check`
- [ ] 2.4b Register `version` (and `changeset`) in completion — NOT-DONE: the `command === 'module'` subcommand list (`completion.ts:157`) omits `version` and `changeset`; `bun run test:completion` is manual/runtime — not verified here

## 3. Changeset mechanism (the standard app path)

- [x] 3.1 Ship the changeset consumer once in `@celilo/cli` — done: `apps/celilo/src/module/versioning/changeset-version.ts` (parse/plan/render) + authoring helper `apps/celilo/src/cli/commands/module-changeset.ts` + consumer `module-version.ts`
- [x] 3.2 Wire `celilo module version` for `changeset` kind to apply pending changesets — done: `module-version.ts:87-148` reads `.changeset/*.md` keyed by module id, stamps version, writes CHANGELOG, deletes consumed changesets

## 4. Deploy posture

- [x] 4.1 Derive posture from payload semver delta — done: `apps/celilo/src/services/deploy-posture.ts:47-56` (`classifyVersionDelta`) + `:84-85` (minor/major → safe, else fast)
- [x] 4.2 Default `recipe`/`+N` to fast; honour per-release override — done: `deploy-posture.ts:74-82` (`releasePosture` override precedence) and `:53-54` (build-metadata-only `+N` classified `revision` → fast)

## 5. Migration

- [ ] 5.1 Add `pin` resolvers to wrapper modules (caddy, authentik, forgejo, technitium) — NOT-DONE: no `version_source` block in any `modules/*/manifest.yml`; no resolver scripts present
- [ ] 5.2 Adopt `changeset` on first-party apps (lunacycle, celilo-website) — NOT-DONE: no `.changeset/` dir or `version_source: {kind: changeset}` in those modules' manifests
- [x] 5.3 Leave payload-less modules (iptables) as `recipe` — done (default): `recipe` is the schema default when the block is absent (`schema.ts:457-459`); no action required and none taken

## 6. Verify

- [ ] 6.1 `bun test && bun run test:integration` — (manual/runtime — not verified here)
- [ ] 6.2 Confirm a large one-time wrapper jump orders cleanly in the registry and poll-CD — (manual/runtime — not verified here; blocked anyway by 5.1 not-done)
