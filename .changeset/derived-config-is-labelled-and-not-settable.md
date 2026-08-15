---
'@celilo/cli': patch
---

`module config set` now refuses every value celilo derives, not just
infrastructure ones, and `config get` / `module status` stop presenting a derived
value as if the operator had chosen it.

`set` previously refused only `source: infrastructure`. Setting a `capability`-
or `system`-sourced value reported success, wrote the row, and was discarded on
the next deploy — `celilo module config set authentik auth_url …` being the live
example. Each source now gets a refusal aimed at its own upstream, because fixing
the source fixes every consumer at once where pinning one module hides the
divergence.

`config get` shows derived values in their own labelled section, read from the
resolution context rather than the config rows, so it reports what celilo
computes right now — including values that were never written down.

Note for anything else that needs this distinction: `source` is the authority,
never the presence of a `derive_from`. `iptables` declares `firewall_ip` as
`source: user` with `derive_from: "$machine:ipAddress"` because `$machine:`
derives are answered by the config interview. Treating it as derived would refuse
an operator correcting their own firewall address.
