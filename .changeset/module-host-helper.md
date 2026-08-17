---
'@celilo/e2e': minor
---

`execOnModuleHost` — reach a module's host without knowing how it came to exist.

`net.exec('caddy', …)` does not name a host; it names a COMPOSE SERVICE, which
exists only because the topology declared a machine. Place the same module on a
container service and celilo provisions the host itself: no compose service by
that name, and the call fails in a way that reads as the module breaking.

That coupling is the one thing standing between the suite and the conversions in
celilo#815 — every candidate suite execs on its module's host by
compose-service name. `execOnModuleHost` asks celilo where the module landed and
reaches it accordingly: compose exec for a declared machine, plain `docker exec`
for a provisioned guest, which is a real container the compose project knows
nothing about.

`moduleHost(id)` exposes the same resolution when a test needs the hostname or
vmid rather than a command. It throws when the module is not deployed, because
"not deployed" and "could not read the placement" want different reactions and
should not both arrive as an empty string.
