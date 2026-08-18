---
"@celilo/capabilities": minor
"@celilo/cli": minor
---

Name the browser celilo provisions, and let an operator ask about it.

`@celilo/capabilities` gains `resolveBrowser()`, which returns the
management host's provisioned browser — its executable path, flavour,
browser version, pinned client version and revision — or throws a
`BrowserUnavailableError` carrying `reason: 'not_provisioned' | 'unusable'`
and a message naming the fix. Consumers pass the path to their launcher
explicitly, which bypasses Playwright's revision-keyed cache resolution, so
bumping a consumer's client can no longer move the browser out from under
it. `moduleArtifactDir()` resolves a module's per-run artifact directory
from outside a hook, where there is no `HookContext` to read it from.

`celilo system doctor` gains browser and font rows. Both are declared on
every management host, whether or not the browser is installed — a
not-provisioned browser is deliberately not a check failure, so the doctor
row is the only place an operator finds out one is missing.
