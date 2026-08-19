---
'@celilo/capabilities': minor
---

`waitFor` accepts a `timeoutMs` wall-clock budget alongside `attempts`.

A poll whose per-iteration cost varies — one SSH round trip per pending item,
say — makes `attempts × intervalMs` a poor proxy for elapsed time, and
overrunning can trip a hook's idle-timeout. With `timeoutMs` set the deadline is
the budget and the attempt cap stops being the binding constraint unless the
caller sets one. The deadline is checked after each poll, so a caller with an
already-spent budget still gets one real check rather than reporting a timeout
it never measured.

Unlocks converting caddy's hand-rolled ACME cert poll
(`modules/caddy/scripts/setup-network.ts`) to the primitive — that conversion
follows once this version is published, since modules run their bundled copy
(celilo#173).
