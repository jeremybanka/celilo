## ADDED Requirements

### Requirement: Published package has no monorepo detection

The published `@celilo/e2e` package SHALL NOT detect a monorepo at runtime. Its behavior
SHALL be identical whether run from a consumer install or celilo's own tree; the only
difference is whether an explicit dev input is injected. No `import.meta.dir`-based or
`modules/`-marker environment guessing SHALL remain.

#### Scenario: Consumer install is unaffected by stray directories

- **WHEN** the published package runs in a consumer install that happens to contain a
  `node_modules/modules` directory
- **THEN** it SHALL take the consumer path and SHALL NOT attempt the monorepo workspace-pack
  path
- **AND** it SHALL NOT crash with an ENOENT into `node_modules/`

### Requirement: Monorepo dev inputs arrive by explicit injection

When celilo's own dev loop needs to override a public source, it SHALL pass an explicit path
or URL (`--local <path>`, `CELILO_E2E_INFRA_ROOT`, `CELILO_E2E_NPM_REGISTRY`). The package
SHALL NOT discover these; consumers SHALL never set them and the same code path SHALL serve
both.

#### Scenario: celilo dev loop injects paths explicitly

- **WHEN** celilo tests itself
- **THEN** its `package.json` scripts SHALL pass explicit paths/registries in
- **AND** the harness SHALL use the injected values without any filesystem discovery

### Requirement: One root resolver

Exactly one root resolver SHALL survive, shaped like `findCeliloRoot`: explicit env/flag →
`apps/celilo/` marker → undefined graceful fallback. `findMonorepoRoot`, `resolveSuiteRoot`,
and `getRegistryVolumes`' sniff SHALL be deleted outright with no compatibility fallbacks.

#### Scenario: Deleted resolvers surface stale callers via the type-checker

- **WHEN** the four redundant resolvers are removed
- **THEN** `tsc` SHALL enumerate every stale caller
- **AND** each SHALL be routed through the single explicit-first resolver

### Requirement: Monorepo-only tooling is not shipped

`pack-celilo-packages.ts` and `stage-apt-repo.ts` SHALL be removed from the package's
`files[]` and relocated to a monorepo-private location, so a customer tarball carries none
of celilo's build tooling.

#### Scenario: Customer tarball excludes dev tooling

- **WHEN** `@celilo/e2e` is packed for publish
- **THEN** the tarball SHALL NOT include `scripts/pack-celilo-packages.ts` or
  `scripts/stage-apt-repo.ts`

### Requirement: Consumer-smoke recurrence gate

The `npm-consumer-smoke` CI job SHALL install the published `@celilo/e2e` into a clean
directory and run one smoke test, and SHALL be green. It is the recurrence gate proving the
consumer path works.

#### Scenario: Clean-dir install runs a smoke test

- **WHEN** `npm-consumer-smoke` runs
- **THEN** it SHALL `bun add` the published package into a clean directory and run one smoke
  test to completion
- **AND** a red result SHALL block the change from being considered done
