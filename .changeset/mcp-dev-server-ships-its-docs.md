---
'@celilo/mcp-dev-server': patch
---

Ship the authoring docs inside the published package, so a bare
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

The gap had no gate: the existing test only proved resources resolve *in the
monorepo*, which is the one environment the package is not for. A new test packs the
real tarball, extracts it outside the checkout, and fails if any declared resource is
unresolvable from there.
