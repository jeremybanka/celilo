## Status

**~80% done (12/15 implementation tasks).** Archive candidate: **NO** (environment-awareness + one e2e remain).
Evidence: `apps/celilo/src/cli/commands/publish/` (full dir — plan.ts, execute.ts, types.ts, alpha.ts, changesets.ts); `apps/celilo/test-integration/publish/harness.ts` (verdaccio); `scripts/publish.ts` (passthrough shim). Gaps: `PublishEnvironment` detection (5.1/5.2) and the fresh-dir consumer e2e (6.3) are unbuilt.

**Capabilities touched:** `publish-cli`

## 1. Skeleton

- [x] 1.1 Create `apps/celilo/src/cli/commands/publish/` and move `scripts/publish.ts` logic — done: full dir exists (`index.ts`, `workspace.ts`, `preflight.ts`, `consumer-pins.ts`, `global-install.ts`, `module-registry.ts`, `alpha.ts`, `changesets.ts`, `types.ts`, `plan.ts`, `execute.ts`, `helpers.ts`)
- [x] 1.2 Register `celilo publish` in the command tree; add completion — done: dispatched `apps/celilo/src/cli/index.ts:1349,1574`; top-level completion entry `apps/celilo/src/cli/completion.ts:48`. (`bun run test:completion` is manual/runtime — not verified here. Note: sub-verbs `publish modules/e2e/status/history` from the proposal are not registered as completions, but are not tasks here.)
- [x] 1.3 Keep `scripts/publish.ts` as a passthrough — done: `scripts/publish.ts` (21 lines) forwards to `apps/celilo/src/cli/commands/publish/index.ts#main`

## 2. Planning / execution split

- [x] 2.1 Define the typed `PublishPlan` (workspaces, consumer-pins, globals, modules) — done: `apps/celilo/src/cli/commands/publish/types.ts:245` (`interface PublishPlan`)
- [x] 2.2 Refactor each phase into pure `plan(env)` + side-effecting `execute(plan)` — done: `plan.ts` (`planPublish` composes per-phase pure planners, reads-only) + `execute.ts`
- [x] 2.3 Make `--dry-run` = compute plan, print, exit — done: `index.ts:116,232` (`handleDryRun`), `plan.ts:87` (`displayPlan`)

## 3. Alpha tagging

- [x] 3.1 Migrate `--alpha` / `--promote` handlers into `alpha.ts` with tests — done: `apps/celilo/src/cli/commands/publish/alpha.ts` + `alpha.test.ts`; flags wired `index.ts:118-` (`--alpha`, `--track-alpha`, `--alpha-modules`, `--promote`)

## 4. Changesets

- [x] 4.1 Add `@changesets/cli` dev dep; init `.changeset/` — done: `package.json:23` (`@changesets/cli ^2.31.0`); `.changeset/config.json` present
- [x] 4.2 `celilo publish` reads pending changesets to compute bumps; falls back to manual bump — done: `apps/celilo/src/cli/commands/publish/changesets.ts` (`listPendingChangesets`, `applyPendingChangesets` via `bunx changeset version`); wired `index.ts:39-42`, `--skip-changesets` fallback `:121`

## 5. Environment awareness

- [ ] 5.1 Implement `PublishEnvironment` detection (publisher box / CI runner / consumer machine) as a passed parameter — NOT-DONE: no `PublishEnvironment` type or detection function; only ad-hoc monorepo-root reads (`helpers.ts:37-39`), no publisher/CI/consumer classification
- [ ] 5.2 Consumer machines no-op + advise; CI runs `-y` with stricter preflight — NOT-DONE: no consumer no-op path, no CI-detection (`process.env.CI`) branch in the publish dir
- [x] 5.3 Make registry target configurable (`npm_publish_target`) so publish can point at a cache node — done: `workspace.ts:325-339` (`buildPublishArgs` with `registryTarget`), tested `workspace.test.ts:306-330`

## 6. Test surface

- [x] 6.1 Unit-test every pure planner — done: `consumer-pins.test.ts`, `global-install.test.ts`, `workspace.test.ts`, `module-registry.test.ts`, `changesets.test.ts`, `alpha.test.ts`
- [x] 6.2 Verdaccio-backed integration test for workspace publish + global update — done: `apps/celilo/test-integration/publish/harness.ts` (verdaccio) + `normal-mode.test.ts` / `alpha-mode.test.ts` / `promote-mode.test.ts`
- [ ] 6.3 Fresh-dir consumer e2e: `bun add -g @celilo/cli@<just-published> && celilo publish --dry-run` — NOT-DONE: no such test (`e2e/tests/install-sh.test.ts` covers install.sh bootstrap, not `publish --dry-run` from a consumer install)

## 7. Verify

- [ ] 7.1 `bun test && bun run test:integration` — (manual/runtime — not verified here)
- [ ] 7.2 Confirm `bun run publish` (via passthrough) still works with the existing flag surface — (manual/runtime — passthrough shim exists `scripts/publish.ts`, but end-to-end run not verified here)
