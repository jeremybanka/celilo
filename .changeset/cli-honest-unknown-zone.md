---
'@celilo/cli': minor
---

`detectZoneFromIp` returns `'unknown'` instead of claiming `'external'` when no
declared subnet contains an address. `machine add` resolves that honestly: a
publicly routable address becomes `external`, and a private address in no
declared subnet fails asking for `--zone` rather than being labelled as facing
the internet. Its per-interface listing now says "unaccounted for" instead of
`(external)`.
