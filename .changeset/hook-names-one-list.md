---
'@celilo/capabilities': minor
'@celilo/cli': patch
---

The four hand-maintained hook-name lists become one (celilo#821).

`HOOK_NAMES` in `@celilo/capabilities` is now the only place a lifecycle hook
name is written. `HookName` derives from it, celilo's copy re-exports it, the
contract signature table is keyed by it, and the manifest schema's `hooks` block
declares `satisfies Record<HookName, …>` — so adding a name to some lists and
not others is a type error rather than a silent divergence.

Fixes the one real drift: `reconcile_routes` was missing from celilo's `HookName`,
so caddy's public_web reconcile hook was a hook half the codebase did not believe
in.
