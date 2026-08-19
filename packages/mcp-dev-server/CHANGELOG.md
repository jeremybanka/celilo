# @celilo/mcp-dev-server

## 0.2.8

### Patch Changes

- 77a56d4: `celilo module secret get` is now documented in `celilo module --help` and
  offered by tab completion. The command already existed and worked; it was simply
  undiscoverable, which is why a module shipped asking an operator to invent a
  password that celilo could have generated and handed back.

  The module-authoring MCP server's rule list now states the same thing to anyone
  building a module: celilo generates secrets, a human never invents one. Declare
  `generate:` and read the value back with `module secret get`; reserve
  `secret set` for a credential somebody else issued or one that must match
  something off-fleet.

## 0.2.7

### Patch Changes

- 1c25af5: The scaffolded e2e stub no longer shows a `deployFirewall()` call that has been
  wrong since 2026-08-14.

  `963b1d5c` removed `deployFirewall({ zones })` in favour of deriving the
  firewall's legs from the topology, and updated the commented example in
  `scaffold.ts` to match — but its changeset named `@celilo/e2e` and `@celilo/cli`
  only. So the source changed and the package never shipped, and every module
  scaffolded from the published copy still hands new authors the removed
  signature to uncomment.

  That is exactly the drift the publish preflight is built to catch, and it caught
  it: `@celilo/mcp-dev-server@0.2.6` is on npm with commits landed after its last
  version bump. The lesson is about the changeset, not the code — a change that
  edits a file must name every package that ships that file, and a sample inside a
  template is shipped code even when it is commented out.

- Updated dependencies [baf2c70]
- Updated dependencies [df52b5e]
  - @celilo/capabilities@2.0.0

## 0.2.6

### Patch Changes

- Updated dependencies [587326d]
  - @celilo/capabilities@1.0.0

## 0.2.5

### Patch Changes

- Updated dependencies [5f6a79d]
  - @celilo/capabilities@0.11.0

## 0.2.4

### Patch Changes

- Updated dependencies [f526a98]
- Updated dependencies [5cf6821]
  - @celilo/capabilities@0.10.0

## 0.2.3

### Patch Changes

- ecf647d: Fix two silently-vanished doc resources and stale capability metadata, and put the
  package's tests back in the repo test run.

  `readDoc` searched `design/` and `v2/` — both retired in the OpenSpec migration —
  and never searched `reference/`, where `MODULE_DEVELOPMENT_GUIDE.md` actually lives.
  So `guide://module-development` resolved to `null` and was dropped from
  `resources/list`, even though step 1 of the server's own instructions tells an agent
  to read it. `guide://versioning` pointed at `MODULE_VERSIONING.md`, which no longer
  exists anywhere; its content is now the "Module Versioning" section of the
  development guide, so the redundant resource is removed and the two instruction
  pointers repoint there.

  `list_capabilities` was serving `external_web` and `notification` with the
  "(no summary on file)" placeholder and no providers, because `META` was not updated
  when those capabilities landed.

  None of this was caught because `@celilo/mcp-dev-server` was absent from the root
  `test` script. That script now runs every `@celilo/*` package, and two gates keep it
  that way: the server's test suite fails if any _declared_ resource is unresolvable in
  the monorepo, and a new workspace gate fails if a package has `*.test.ts` files but no
  `test` script.

- a07c354: Ship the authoring docs inside the published package, so a bare
  `npm i @celilo/mcp-dev-server` actually serves them.

  This server exists for developers who do NOT have the celilo monorepo checked out,
  and its own MCP `instructions` blob opens with "read **guide://module-development**
  and **guide://primitives** first". Neither resolved in a consumer install — and nor
  did the other four: `readDoc` resolves docs from an installed `@celilo/cli` or from a
  monorepo checkout, and this package depends on neither, so `cliDir()` and `repoRoot()`
  were both `null` there. `resourceList()` deliberately omits what it can't resolve, so
  all five `guide://` docs plus `schema://manifest` vanished from `resources/list`
  without an error anywhere. A consumer got the capability contracts and the hook
  contract, and none of the prose that explains how to use them.

  The six files are now copied into the package's own gitignored `docs/` at `prepack`
  and shipped via `files[]` — no checked-in duplicate, and each doc keeps its single
  canonical home (`GLOSSARY.md` at the repo root, `MODULE_DEVELOPMENT_GUIDE.md` under
  `reference/`, the rest in `apps/celilo/` and `schemas/`). Taking `@celilo/cli` as a
  dependency was the alternative; it would have dragged the entire CLI into every
  module author's `node_modules` and still missed `GLOSSARY.md`,
  `MODULE_DEVELOPMENT_GUIDE.md` and the manifest schema, all of which live outside
  `apps/celilo/` where its `files[]` cannot reach.

  Doc lookup prefers the live monorepo/CLI copies and falls back to the bundle, so a
  checkout never serves a stale copy left behind by a local `bun pm pack`.

  The gap had no gate: the existing test only proved resources resolve _in the
  monorepo_, which is the one environment the package is not for. A new test packs the
  real tarball, extracts it outside the checkout, and fails if any declared resource is
  unresolvable from there.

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
