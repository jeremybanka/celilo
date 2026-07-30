# @celilo/mcp-dev-server

## 0.2.2

### Patch Changes

- Updated dependencies [9d70606]
- Updated dependencies [2ea146f]
- Updated dependencies [bb36bd3]
  - @celilo/capabilities@0.9.0

## 0.2.1

### Patch Changes

- 869be50: Add `secure-mgmt` to the zones a scaffolded module can declare, so module authors
  can target celilo's control-plane tier. The scaffolder and its manifest schema
  enumerated the zones independently of the core taxonomy and had drifted.

## 0.2.0

### Minor Changes

- 53d0d36: Publish @celilo/mcp-dev-server; teach module authors version discipline

  The module-authoring MCP server is no longer `private` — it publishes to npm so
  external (byoi) authors can `bun add` it, which is the whole point of the tool.

  Also teaches version discipline (the reason a bug fix mis-published as `0.1.0+2`):
  a new `guide://versioning` resource (serves `openspec/changes/module-version-semantics/proposal.md`) plus a
  versioning rule + publish step in the `instructions` blob, and a "Module
  Versioning" section in the Module Development Guide. `+N` is an auto-assigned
  build/recipe revision, not a content bump — bump `manifest.yml#version` for a fix.

  Bump level proposed as minor (additive) — the operator sets the first published
  version at release.

### Patch Changes

- Updated dependencies [4c4ace4]
- Updated dependencies [1ae196c]
  - @celilo/capabilities@0.7.0
