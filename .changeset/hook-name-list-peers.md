---
"@celilo/capabilities": minor
"@celilo/cli": minor
---

Add `list_peers` to `HOOK_NAMES`, with its contract and manifest-schema entries.
Additive: a new optional hook name modules may declare. Unblocks celilo#929, the
`wireguard` hook that reports what a tunnel is actually carrying.
