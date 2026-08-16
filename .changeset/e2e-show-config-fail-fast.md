---
---

test(technitium): let the e2e suite fail where it breaks, not 200 lines later.

`module show-config` was called with `{ check: false }`, so when it died on a
fatal SQLITE_BUSY (#798) the error became an empty string and surfaced much
later as a DNS assertion — which read as a resolver bug and was not one. The
command is expected to succeed, so it is now checked, and a missing
`dns_ingress_ip` throws with the command's own output attached.

Test-only; no package release and no module content change.
