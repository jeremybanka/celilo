---
"@celilo/mcp": patch
---

Stop the MCP server accumulating ssh connections to the celilo API.

The 60s tool-surface refresh fired unconditionally, so a poll that outran its
interval (a healthy round trip is ~8s; a loaded server is slower) got a second
ssh connection stacked on it, then a third — each holding an `api-serve`
resident on the far end, which made the server slower still. 656 orphaned ssh
clients accumulated on one machine and drove celilo-mgr into sshd MaxStartups
throttling, locking the control plane out for ~30 minutes.

Three guards: the refresh loop now runs one poll at a time; background reads
(`commands --json`, `service list --json`) hang up after 30s instead of parking
on a wedged server forever; and the process kills any ssh children it still
holds when it exits, so a restart of the MCP server no longer abandons them.

The server-side half — `celilo api-serve` outliving the SSH session that
spawned it — is celilo#921 and is not addressed here.
