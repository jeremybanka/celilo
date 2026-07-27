# Alpha Publish Tagging

## Purpose

The publish pipeline (`bun run publish`) can ship iteration builds as
`X.Y.Z-alpha.N` pre-releases under npm's `alpha` dist-tag, then promote a
verified alpha to the real `X.Y.Z` release only after the consumer's e2e is green.
This keeps bug-shakeout iterations out of the `latest` stream so downstream
consumers get a clear signal of which version is production-ready, using npm's
existing dist-tag mechanism rather than new infrastructure.

## Requirements

### Requirement: Alpha publishes use npm's alpha dist-tag

`bun run publish --alpha` SHALL publish the workspace package under npm's `alpha`
dist-tag (via `bun publish --tag alpha`) rather than `latest`. Consumers running
plain `bun add <pkg>` SHALL continue to receive the latest non-alpha version;
consumers running `bun add <pkg>@alpha` SHALL opt into the iteration stream.

#### Scenario: Alpha does not move latest

- **WHEN** an operator runs `bun run publish --alpha`
- **THEN** the alpha version SHALL be published under the `alpha` dist-tag
- **AND** the `latest` dist-tag SHALL remain unchanged

### Requirement: Alpha version format and auto-increment

An alpha version SHALL take the form `X.Y.Z-alpha.N`, where `X.Y.Z` is the next
intended real version and `N` auto-increments per alpha within that `X.Y.Z`. The
publisher SHALL determine `N` by querying npm for existing `X.Y.Z-alpha.*`
versions and using max+1 (or 0 if none). Semver pre-release ordering SHALL hold:
`X.Y.Z-alpha.0` < `X.Y.Z-alpha.1` < `X.Y.Z`.

#### Scenario: N auto-increments

- **WHEN** `X.Y.Z-alpha.0` already exists on npm and the operator runs `--alpha`
- **THEN** the publisher SHALL publish `X.Y.Z-alpha.1`

### Requirement: Alpha mutation never lands in source

The `--alpha` publish SHALL rewrite the workspace `package.json` `version` to
`X.Y.Z-alpha.N` only for the duration of the publish, and SHALL restore the
original `X.Y.Z` to source afterward. The `-alpha.N` mutation SHALL NOT be
committed to git.

#### Scenario: Source restored after publish

- **WHEN** an `--alpha` publish completes
- **THEN** the workspace `package.json` on disk SHALL hold the original `X.Y.Z`, not the
  published `-alpha.N`

### Requirement: Alpha publishes skip downstream release phases

An `--alpha` publish SHALL skip the consumer-pin-bump phase (alpha consumers opt in
manually with `@alpha`). It SHALL touch the global install only when the operator
also passes `--track-alpha` (otherwise the global stays on `latest`), and SHALL
skip the module-registry publish phase unless the operator also passes
`--alpha-modules`.

#### Scenario: Global untouched without opt-in

- **WHEN** an operator runs `bun run publish --alpha` without `--track-alpha`
- **THEN** the global install SHALL remain on its `latest` version and SHALL NOT be moved
  to the alpha

#### Scenario: Global tracks alpha on opt-in

- **WHEN** an operator runs `bun run publish --alpha --track-alpha`
- **THEN** the global-update verification SHALL expect the global to land on the alpha
  version string rather than the bare `X.Y.Z`

### Requirement: Promote ships an alpha as the final release

`bun run publish --promote <pkg>@<X.Y.Z-alpha.N>` SHALL promote a verified alpha to
the real release. It SHALL verify the named alpha exists on npm, rewrite the
workspace `package.json` to the non-alpha `X.Y.Z`, publish that as the new
`latest`, restore the original source version, and then run the full downstream
release phases (consumer pin bumps, global update, module registry) as a real
release.

#### Scenario: Promote to latest

- **WHEN** an operator runs `bun run publish --promote <pkg>@X.Y.Z-alpha.3` for an alpha
  that exists on npm
- **THEN** `X.Y.Z` SHALL be published as the new `latest`
- **AND** the downstream release phases SHALL run as for a real release

#### Scenario: Promote a nonexistent alpha

- **WHEN** the named alpha does not exist on npm
- **THEN** the promote SHALL fail rather than publish

### Requirement: Module registry excluded from alpha stream

Alpha pre-releases SHALL NOT be published to the celilo.computer module registry by
default. The module registry uses `X.Y.Z+N` build revisions rather than semver
pre-releases; because modules are cheap to republish, iteration noise there is
tolerable and alpha→revision cross-mapping is deliberately not performed unless the
operator passes `--alpha-modules`.

#### Scenario: Modules not alpha-published by default

- **WHEN** an operator runs `bun run publish --alpha` without `--alpha-modules`
- **THEN** no alpha SHALL be published to the module registry
