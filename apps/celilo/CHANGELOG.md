# @celilo/cli

## 0.8.1

### Patch Changes

- Republish of 0.8.0 with resolved dependency ranges. 0.8.0 was published via `changeset publish` (which uses `npm publish`) instead of `bun run publish`/`bun publish`, so its `@celilo/*` deps shipped as literal `workspace:^` and failed to install outside the monorepo. 0.8.0 is deprecated on npm. Same code as 0.8.0 (the module versioning engine).

## 0.8.0

### Minor Changes

- 485380e: Module versioning engine (ISS-0151 / openspec/changes/module-version-semantics/proposal.md): `manifest.yml#version` becomes the sourced payload version, with `+N` as the recipe revision and the capability contract staying in `provides`.

  - New optional manifest field `version_source: { kind: pin | changeset | recipe }` (default behaviour unchanged when absent).
  - New `celilo module version` — stamps a changeset-kind module's version into `manifest.yml` from module-id-keyed `.changeset/*.md`, writes a CHANGELOG, consumes the changesets.
  - New `celilo module changeset` — authors a module-id-keyed changeset (the celilo stand-in for `changeset add`).
  - `celilo module check` and `celilo module publish` now skip the source-after-manifest stale gate for `changeset`/`pin` modules (ordered by `+N` / checked against the upstream pin), while keeping it for hand-maintained `recipe`/unset modules.
