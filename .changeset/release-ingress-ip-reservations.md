---
'@celilo/cli': minor
'@celilo/core': minor
---

Release ingress-IP reservations when a module is removed, and add `celilo ipam ip edit`.

`ensureIngressIps` reserved an `internal`-subnet address at generate time and
nothing released it at removal, so every install/remove cycle permanently burned
one address from the static range — silently (celilo#892). `deallocateForModule`
now releases them, in BOTH reason formats: the current
`ingress:<module>:<variable>` and the pre-celilo#879 `dns-ingress:<module>` that
existing installations still hold. A reinstall after a remove now reuses the same
address instead of walking forward.

`celilo ipam ip edit <ip> --reason <reason> [--zone <zone>]` changes an
exclusion's reason in place. The include-then-exclude alternative drops the row
for a moment and can race an allocation into the address it was holding.
