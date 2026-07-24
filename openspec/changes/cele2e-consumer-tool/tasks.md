## 1. Phase 0 — stop the bleeding

- [ ] 1.1 Point `findMonorepoRoot` at the `apps/celilo/package.json` marker instead of `modules/`
- [ ] 1.2 Delete `pack-celilo-packages.ts`'s `import.meta.dir` REPO_ROOT; take the root from its caller

## 2. Phase 1 — unship the dev tooling (D3)

- [ ] 2.1 Remove `scripts/` from `packages/e2e/package.json` `files[]`
- [ ] 2.2 Relocate `pack-celilo-packages.ts` and `stage-apt-repo.ts` to a monorepo-private location
- [ ] 2.3 Fix the two in-repo callers (`build.ts`, `publish/workspace.ts`); drop the now-useless `existsSync(packScript)` guards

## 3. Phase 2 — collapse the resolvers (D5)

- [ ] 3.1 Delete `findMonorepoRoot`, `resolveSuiteRoot`, and `getRegistryVolumes`' `import.meta.dir` sniff
- [ ] 3.2 Route survivors through one explicit-first resolver shaped like `findCeliloRoot`
- [ ] 3.3 `getRegistryVolumes` becomes "always `./netapps:/uploads:ro`; the monorepo passes its modules dir explicitly"
- [ ] 3.4 Let `tsc` enumerate stale callers of the deleted names; fix each (no `??` fallbacks)

## 4. Phase 3 — delete monorepo branches in build.ts (D1/D2/D4)

- [ ] 4.1 Reduce `stageSimulatorInputs` to `stageFromPublic`
- [ ] 4.2 Make the website build, `packageNetapp` CLI shell-out, `discoverModuleDirs`, and `stageAptRepo` either move to the monorepo dev script or take an explicit path

## 5. Phase 4 — celilo's own dev loop (D4)

- [ ] 5.1 Wire root `package.json` scripts + the `.forgejo` CI invocation to pass explicit paths/registries
- [ ] 5.2 Verify celilo tests itself with a package that knows nothing about monorepos

## 6. Recurrence gate

- [ ] 6.1 Get `npm-consumer-smoke` green: clean dir, `bun add` published `@celilo/e2e`, run one smoke test
- [ ] 6.2 No phase is done while that job is red
