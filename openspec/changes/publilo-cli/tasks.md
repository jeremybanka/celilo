## 1. Skeleton

- [ ] 1.1 Create `apps/celilo/src/cli/commands/publish/` and move `scripts/publish.ts` logic in one phase at a time (workspace.ts first)
- [ ] 1.2 Register `celilo publish` in `command-registry.ts`; add completions in `completion.ts`; pass `bun run test:completion`
- [ ] 1.3 Keep `scripts/publish.ts` working as a passthrough to `celilo publish` during migration

## 2. Planning / execution split

- [ ] 2.1 Define the typed `PublishPlan` (workspaces, consumer-pins, globals, modules)
- [ ] 2.2 Refactor each phase into pure `plan(env)` + side-effecting `execute(plan)`
- [ ] 2.3 Make `--dry-run` = compute plan, print, exit

## 3. Alpha tagging

- [ ] 3.1 Migrate `--alpha` / `--promote` handlers into `alpha.ts` with tests

## 4. Changesets

- [ ] 4.1 Add `@changesets/cli` dev dep; init `.changeset/`
- [ ] 4.2 `celilo publish` reads pending changesets to compute bumps; falls back to manual bump when none present

## 5. Environment awareness

- [ ] 5.1 Implement `PublishEnvironment` detection (publisher box / CI runner / consumer machine) as a passed parameter
- [ ] 5.2 Consumer machines no-op + advise; CI runs `-y` with stricter preflight
- [ ] 5.3 Make registry target configurable (`npm_publish_target`) so publish can point at a cache node

## 6. Test surface

- [ ] 6.1 Unit-test every pure planner (preflight checks, stale calcs, consumer-pin walk)
- [ ] 6.2 Verdaccio-backed integration test for workspace publish + global update
- [ ] 6.3 Fresh-dir consumer e2e: `bun add -g @celilo/cli@<just-published> && celilo publish --dry-run`

## 7. Verify

- [ ] 7.1 `bun test && bun run test:integration`
- [ ] 7.2 Confirm `bun run publish` (via passthrough) still works with the existing flag surface
