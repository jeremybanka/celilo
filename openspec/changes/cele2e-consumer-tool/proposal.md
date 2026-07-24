## Why

The published `@celilo/e2e` package tries to serve two masters: a **customer** running e2e
tests for their own module (use-case 1), and **celilo testing itself** (use-case 2). It
decides which it is by sniffing the filesystem at runtime — five independent, mutually
disagreeing "where is the repo root?" derivations, most keyed on the generic word
`modules/`. That sniff is a bug generator: on 2026-07-16 a stray empty
`~/.bun/install/global/node_modules/modules` directory false-positived two detectors at
once, made a consumer install take the monorepo workspace-pack path, and crashed with a raw
ENOENT into `node_modules/`. The capability (`stageFromPublic`) was present and correct; the
detection was wrong.

The settled principle (S3, 2026-05-13, never implemented) is the fix: **the shipped package
should have ZERO monorepo awareness** — no monorepo detection, only consumer behavior.
Use-case 2 does not need a published binary to test itself; it has the source and a
`package.json` script that passes explicit paths. This change is unshipped except for the
already-correct `findCeliloRoot` pattern (the one resolver worth keeping) and the
already-shipped `stageFromPublic` consumer path.

## What Changes

- The published `@celilo/e2e` SHALL contain no monorepo detection and no monorepo-only code.
  Consumer behavior is the only behavior (D1).
- Monorepo dev inputs SHALL arrive by explicit injection — `--local <path>`,
  `CELILO_E2E_INFRA_ROOT`, `CELILO_E2E_NPM_REGISTRY` — never by discovery (D2, S3).
- Monorepo-only tooling (`pack-celilo-packages.ts`, `stage-apt-repo.ts`) SHALL move out of
  the package and out of `files[]` (D3).
- celilo's own dev loop SHALL run from `package.json` scripts against workspace source with
  explicit paths, not through the published binary's discovery logic (D4).
- Exactly one root resolver SHALL remain, shaped like `findCeliloRoot` (explicit env/flag →
  `apps/celilo/` marker → undefined). The other four are deleted outright, no `??` fallbacks
  (D5, Rule 3.9).
- The `npm-consumer-smoke` gate SHALL be green as the recurrence gate for all of this.

## Capabilities

### New Capabilities

- `cele2e-consumer-package`: the shipped `@celilo/e2e` behaves identically for every user —
  consumer-only, no monorepo detection, explicit injection for the celilo dev loop.

### Modified Capabilities

<!-- none: no existing OpenSpec capability contract changes; this is an internal
     package-shape refactor. -->

## Impact

- **Rip:** `packages/e2e/scripts/pack-celilo-packages.ts`, `packages/e2e/scripts/stage-apt-repo.ts`,
  `build.ts` `findMonorepoRoot`/`discoverModuleDirs`, `index.ts` `resolveSuiteRoot`,
  `docker-compose-generator.ts` `getRegistryVolumes`' `import.meta.dir` sniff.
- **Keep / model on:** `container-manager.ts` `findCeliloRoot`; `build.ts` `stageFromPublic`.
- **Modify:** `packages/e2e/package.json` `files[]`;
  `apps/celilo/src/cli/commands/publish/workspace.ts` (packer caller);
  `build.ts` `stageSimulatorInputs`; celilo's root `package.json` + `.forgejo` CI invocation.
- **Gate:** `npm-consumer-smoke` (`ce-1pe`) must go and stay green.
- **Out of scope / demolition-aware:** do not build elaborate `--published` staging — the
  registry sim is scheduled for replacement by the real `npm-cache-node` (`ce-z1b`).
