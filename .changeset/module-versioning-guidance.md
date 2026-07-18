---
---

docs: teach module authors when to bump `version:` vs let `+N` increment

A bug fix published as `0.1.0+2` because nothing taught the author that `+N` is an
auto-assigned build/recipe revision, not a content bump. This is a teaching fix
(no publish-flow code): the dev MCP server gains a `guide://versioning` resource
(serves v2/MODULE_VERSIONING.md) and a versioning rule + publish step in its
instructions, and the Module Development Guide gains a "Module Versioning" section.
Empty changeset: docs + the private `@celilo/mcp-dev-server`, no package release.
