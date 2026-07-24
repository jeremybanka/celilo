## Why

`scripts/publish.ts` has grown to ~1300 lines, four imperative phases, and a sprawl of flags
(`--dry-run`, `--release-touch`, `--allow-stale`, and `--alpha` once added). It ships
`@celilo/*` packages to npm, bumps consumer pins everywhere, upgrades the operator's global
binaries, and publishes module `.netapp`s to the celilo registry — a real CLI hiding inside a
bash-runnable script, with no completions, no useful `--help`, and no automated tests of its
own. Debugging is "add console.log, re-run a real publish" — which is why releases like
0.7.11/12/13 were burned chasing one bug.

Nothing here is shipped: `scripts/publish.ts` still works, but its graduation into
`celilo publish` is unbuilt. This change graduates it into a first-class, tab-completed,
testable `@celilo/cli` subcommand with a planning/execution split.

Overlaps with `private-npm-registry` and `publilo-npm-registry` (all three are "publishing"):
those two are the **registry the CLI targets** (the self-hosted `npm-cache-node` module and
its decentralized-flow vision); this change is the **client CLI** that computes and executes
the publish, registry-target-aware so it can publish to a cache node as well as / instead of
npmjs.

## What Changes

- `celilo publish` SHALL become a top-level `@celilo/cli` subcommand replacing
  `scripts/publish.ts`, with subcommands: `publish` (main flow), `publish modules [<name>]`,
  `publish e2e`, `publish status`, `publish history`, and flags `--dry-run`,
  `--release-touch`, `--alpha`, `--promote <pkg>@<v>`, `--allow-stale`, `-y`.
- A typed `PublishPlan` SHALL be the central data structure: `plan(env)` is pure (preflight,
  stale calcs, consumer-pin walk, globals, modules-to-publish) and `execute(plan)` performs
  side effects. Dry-run is "compute plan, print, exit."
- Publishing SHALL be **environment-aware**: full flow on the publisher box, `-y`-baked
  stricter flow on a CI runner, no-op-plus-advice on a consumer machine (detected by absence
  of a monorepo checkout). `PublishEnvironment` is a passed parameter, not a global.
- `@changesets/cli` SHALL drive version bumps: pending `.changeset/*.md` compute the bumps,
  falling back to today's manual `package.json` bump when no changesets are present.
- Every new subcommand SHALL register in `completion.ts` and pass `bun run test:completion`.
- The publish flow SHALL gain its own automated test suite (pure-planner unit tests, a
  verdaccio-backed execution integration test, and a fresh-dir consumer e2e).
- `scripts/publish.ts` SHALL remain a passthrough during migration, preserving `bun run
  publish` muscle memory and the existing flag surface.

## Capabilities

### New Capabilities

- `publish-cli`: the `celilo publish` command surface, its plan/execute model, environment
  detection, changeset-driven bumps, and its test surface.

### Modified Capabilities

<!-- none -->

## Impact

- `apps/celilo/src/cli/commands/publish/` — new dir (`index`, `preflight`, `workspace`,
  `consumer-pins`, `global-install`, `module-registry`, `alpha`, `changesets`, `types`).
- `apps/celilo/src/cli/command-registry.ts` + `completion.ts` — register `publish`.
- `scripts/publish.ts` — becomes a thin passthrough, eventually removed.
- `apps/celilo/test-integration/publish/` — new integration tests (verdaccio-backed).
- `.changeset/` — added if changesets adopted; `@changesets/cli` as a dev dep.
- Registry-target-aware: reads `npm_publish_target` to point `bun publish --registry` at a
  self-hosted cache node when one is configured (see `private-npm-registry`).
