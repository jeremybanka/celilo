---
'@celilo/e2e': patch
---

Fix `respondWith()`'s responder-replacement kill, which matched nothing.

It ran `pkill -f "celilo events respond"`, but inside the e2e management image
`celilo` is a dev-mode shim that execs `bun run .../index.ts events respond ...`,
so the literal word never appears contiguous with `events respond` in the running
process's argv. The pattern matched nothing and `|| true` swallowed it, so a
second `respondWith()` call left the FIRST responder — and its stale values map —
running alongside the new one instead of replacing it.

The method documents itself as idempotent ("calling twice replaces the prior
values map"). It was not.
