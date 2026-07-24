---
---

feat(registry-server): RFC 7662 introspection verify-bridge for idp identity tokens (ce-s7e)

Empty changeset — `@celilo/registry-server` is a private package (baked into the
celilo-registry module binary, not npm-published), so this ships no npm package
release. The registry now verifies publish tokens two ways: opaque publish tokens
authorize locally as before (backward compat), and an idp identity token unknown
to the opaque set is verified via RFC 7662 introspection against the idp
(`{active, sub, groups, exp}` → claim→scope), failing CLOSED on any error.
See apps/celilo/designs/SECURE_MODULE_PUBLISH.md §5[D-A].
