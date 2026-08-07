---
'@celilo/cli': patch
---

Honor a bus subscriber's declared `timeout_ms` when running its hook (celilo#622).

The value was validated, stored, displayed — and never consulted. The dispatcher
already capped the handler subprocess at `timeout_ms`, but inside that subprocess
the hook executor applied its own hardcoded 60s total / 30s idle defaults, so the
declaration never reached the thing it was meant to bound.

`celilo events run-hook` now passes the subscription's `timeout_ms` down through
`runNamedHook` to the executor. An explicitly declared timeout also **replaces**
the 30s idle heuristic rather than being capped by it: honoring a declared 120s
total while still killing at 30s of silence would honor the declaration in name
only, which is exactly how namecheap's ddns `refresh_registrations` was being
abandoned every 15-minute tick.
