## Status

**~15% done (2/13 implementation tasks).** Archive candidate: **NO** (the whole
Phase 1–4 refactor is unshipped).
Only the Phase-0 "stop the bleeding" fixes landed (both keyed on the
`apps/celilo/package.json` marker). Every resolver the proposal names to DELETE
still exists, and the dev tooling is still shipped in `files[]`.
Evidence:
- `findMonorepoRoot` now uses the `apps/celilo/package.json` marker — `packages/e2e/src/cli/build.ts:40-49` (task 1.1 done).
- `pack-celilo-packages.ts` takes the root from cwd, not `import.meta.dir` — `packages/e2e/scripts/pack-celilo-packages.ts:56-70` (task 1.2 done).
- Still present / unshipped: `resolveSuiteRoot` (`src/cli/index.ts:77`, still keys on `modules/`), `getRegistryVolumes`' `import.meta.dir` sniff (`src/docker-compose-generator.ts:32-34`), `scripts/` still in `packages/e2e/package.json` `files[]`.

**Capabilities touched:** `cele2e-consumer-package`

## 1. Phase 0 — stop the bleeding

- [x] 1.1 Point `findMonorepoRoot` at the `apps/celilo/package.json` marker instead of `modules/` — done: `packages/e2e/src/cli/build.ts:40-49` (ce-dbc).
- [x] 1.2 Delete `pack-celilo-packages.ts`'s `import.meta.dir` REPO_ROOT; take the root from its caller — done: `resolveRepoRoot(startDir = process.cwd())` walks up for the marker; `build.ts` spawns it with `cwd: <repoRoot>` — `packages/e2e/scripts/pack-celilo-packages.ts:56-70` (ce-dae).

## 2. Phase 1 — unship the dev tooling (D3)

- [ ] 2.1 Remove `scripts/` from `packages/e2e/package.json` `files[]` — not done: `"scripts/"` still listed in `files[]` (`packages/e2e/package.json`).
- [ ] 2.2 Relocate `pack-celilo-packages.ts` and `stage-apt-repo.ts` to a monorepo-private location — not done: both still live in `packages/e2e/scripts/`.
- [ ] 2.3 Fix the two in-repo callers (`build.ts`, `publish/workspace.ts`); drop the now-useless `existsSync(packScript)` guards — not done: `existsSync(packScript)` guards still present at `packages/e2e/src/cli/build.ts:121,153`.

## 3. Phase 2 — collapse the resolvers (D5)

- [ ] 3.1 Delete `findMonorepoRoot`, `resolveSuiteRoot`, and `getRegistryVolumes`' `import.meta.dir` sniff — not done: all three still exist (`build.ts:40`, `src/cli/index.ts:77`, `src/docker-compose-generator.ts:33`).
- [ ] 3.2 Route survivors through one explicit-first resolver shaped like `findCeliloRoot` — not done: `resolveSuiteRoot` still keys on the generic `modules/` marker (`src/cli/index.ts:81`); no consolidation.
- [ ] 3.3 `getRegistryVolumes` becomes "always `./netapps:/uploads:ro`; the monorepo passes its modules dir explicitly" — not done: still branches on `existsSync(monorepoModules)` derived from `import.meta.dir` — `src/docker-compose-generator.ts:32-35`.
- [ ] 3.4 Let `tsc` enumerate stale callers of the deleted names; fix each (no `??` fallbacks) — not done (nothing deleted yet; `build.ts:105` still has the `?? findMonorepoRoot(pkgDir)` fallback).

## 4. Phase 3 — delete monorepo branches in build.ts (D1/D2/D4)

- [ ] 4.1 Reduce `stageSimulatorInputs` to `stageFromPublic` — not done: `stageSimulatorInputs` still has the full monorepo branch and only falls back to `stageFromPublic` when no monorepo root — `src/cli/build.ts:97-112`.
- [ ] 4.2 Make the website build, `packageNetapp` CLI shell-out, `discoverModuleDirs`, and `stageAptRepo` either move to the monorepo dev script or take an explicit path — not done: `discoverModuleDirs` (`build.ts:52`) and the monorepo website/pack/stageApt branches remain inline.

## 5. Phase 4 — celilo's own dev loop (D4)

- [ ] 5.1 Wire root `package.json` scripts + the `.forgejo` CI invocation to pass explicit paths/registries — not done: the dev loop still relies on the runtime discovery resolvers (unchanged).
- [ ] 5.2 Verify celilo tests itself with a package that knows nothing about monorepos — not done (depends on 5.1).

## 6. Recurrence gate

- [ ] 6.1 Get `npm-consumer-smoke` green: clean dir, `bun add` published `@celilo/e2e`, run one smoke test — (runtime — not verified here). The gate workflow exists: `.forgejo/workflows/npm-consumer-smoke.yml` (packs workspace `@celilo/*`, installs from a local registry outside the checkout, runs `e2e/tests/smoke.test.ts`). Greenness of a run is not verifiable statically.
- [ ] 6.2 No phase is done while that job is red — (runtime — not verified here).
