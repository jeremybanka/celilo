---
'@celilo/e2e': patch
---

cele2e teardown now removes its volumes, not just containers and networks.

Nothing removed them by name; the only thing that would have was
`docker compose down --volumes`, the same best-effort call that silently does
nothing without a resolvable compose file. 58 leaked `celilo-e2e-<ts>_ssh-keys`
volumes were found on the builder, the oldest months old. The start-of-run
crash-recovery sweep now reuses the same by-name teardown so the two paths
cannot drift apart, and sweeps volumes by prefix as well — a volume can outlive
every container and network of its project, which is how the pile formed.
