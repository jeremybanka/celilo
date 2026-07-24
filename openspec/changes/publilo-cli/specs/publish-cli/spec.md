## ADDED Requirements

### Requirement: celilo publish command surface

The publish flow SHALL be exposed as a top-level `celilo publish` subcommand within
`@celilo/cli`, replacing `scripts/publish.ts`. It SHALL provide subcommands `publish modules
[<name>]`, `publish e2e`, `publish status`, and `publish history`, and flags `--dry-run`,
`--release-touch`, `--alpha`, `--promote <pkg>@<v>`, `--allow-stale`, and `-y`. Every
subcommand SHALL be registered in the completion infrastructure and pass the completion
coverage test. During migration `scripts/publish.ts` SHALL remain a passthrough preserving the
existing flag surface.

#### Scenario: Passthrough preserves muscle memory

- **WHEN** an operator runs `bun run publish` during migration
- **THEN** it SHALL delegate to `celilo publish` and behave with the existing flag surface

#### Scenario: Completion coverage

- **WHEN** `bun run test:completion` runs
- **THEN** every `celilo publish` subcommand SHALL have registered completions

### Requirement: Planning separated from execution

The command SHALL compute a typed `PublishPlan` from a `PublishEnvironment` via a pure
`plan(env)` function, and perform all side effects only in `execute(plan)`. A dry-run SHALL
compute and print the plan without mutating anything; a real publish SHALL compute, confirm,
then execute.

#### Scenario: Dry-run mutates nothing

- **WHEN** an operator runs `celilo publish --dry-run`
- **THEN** celilo SHALL compute and print the `PublishPlan` and exit without publishing,
  bumping pins, or updating globals

#### Scenario: Plan is deterministic

- **WHEN** `plan(env)` runs against a fixed monorepo state and a fixed view of what is on npm
- **THEN** it SHALL produce a deterministic `PublishPlan` (unit-testable without side effects)

### Requirement: Environment-aware publishing

The command SHALL detect its `PublishEnvironment` — publisher box, CI runner, or consumer
machine — passed as a parameter rather than derived from globals. A consumer machine (no
monorepo checkout) SHALL no-op and advise; a CI runner SHALL run with `-y` and stricter
preflight.

#### Scenario: Consumer machine no-ops

- **WHEN** `celilo publish` runs where no monorepo checkout is present
- **THEN** it SHALL not publish and SHALL advise updating the local `@celilo/cli` binary

### Requirement: Changeset-driven version bumps

The command SHALL read pending `.changeset/*.md` via `@changesets/cli` to compute version
bumps, applying them before the publish flow. When no changesets are present it SHALL fall back
to the operator's manual `package.json` bump.

#### Scenario: Changesets compute the bumps

- **WHEN** pending changesets exist at publish time
- **THEN** `celilo publish` SHALL compute and apply the version bumps from them

#### Scenario: Fallback with no changesets

- **WHEN** no changesets are present
- **THEN** `celilo publish` SHALL fall back to today's manually-bumped `package.json` behaviour
