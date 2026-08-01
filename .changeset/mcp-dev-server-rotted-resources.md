---
'@celilo/mcp-dev-server': patch
---

Fix two silently-vanished doc resources and stale capability metadata, and put the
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
that way: the server's test suite fails if any *declared* resource is unresolvable in
the monorepo, and a new workspace gate fails if a package has `*.test.ts` files but no
`test` script.
