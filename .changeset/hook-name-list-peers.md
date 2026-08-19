---
"@celilo/capabilities": minor
"@celilo/cli": minor
---

Add `list_peers` and `reconcile_peers` to `HOOK_NAMES`, with their contract and
manifest-schema entries. Additive: two new optional hook names modules may
declare. Unblocks celilo#929 (report what a tunnel actually carries) and
celilo#934 (converge it on a timer).
