---
'@celilo/capabilities': minor
'@celilo/event-bus': minor
'@celilo/cli': minor
---

Add a `timer.tick.1m` interval and a `reassert_dhcp_dns` hook, so a dns_internal
provider can hold the DHCP-advertised resolver against a router that regenerates it.

An Axon Q1000K recomputes `Device.DHCPv4.Server.Pool.1.DNSServers` from its own
upstream resolver list roughly every 15 minutes, and again on any config commit,
replacing the resolver technitium set with `<router-ip>,<ISP resolver>`. The
original write succeeds and reads back correct, so nothing on the celilo side
noticed: only clients renewing a lease later were handed the wrong resolver, and
which clients those were came down to timing. Measured on the live fleet in
celilo#739.

`TIMER_INTERVALS` gains `1m`. Ticks are only emitted for intervals with a
matching subscriber, so this is inert until something opts in, and the
dispatcher's 1s poll is well inside the resolution it needs. One minute rather
than the existing 5m or 15m because the tick interval IS the worst-case window
in which a renewing client can pick up a bad resolver and keep it for a full
lease.

`reassert_dhcp_dns` joins the hook contract registry, the Zod manifest schema
and the exported JSON Schema. It takes no framework-injected inputs: the hook
derives the address it wants from its own config and reads the device before
writing, so an undrifted minute costs one query and no mutation. That restraint
is load-bearing rather than merely polite, because on this hardware a config
commit is itself a recompute trigger, so an unconditional writer would provoke
the drift it exists to repair.
