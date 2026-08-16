---
'@celilo/core': patch
---

`@celilo/core` gets a `test` script and its first tests, guarding the
interview/stdin invariant behind celilo#606.

The package had no `test` script, so `bun run --filter '@celilo/*' test` silently
skipped it — the only `@celilo/*` package that was skipped, while holding the
SSH/NDJSON remote client, the wire protocol, and the command registry the MCP
builds its entire tool surface from. Nothing in that package has ever been
tested by CI.

The tests assert the property celilo#606 turns on: a raised interview must never
read the process stdin that carries JSON-RPC. That includes a subprocess proof —
JSON piped into a child that raises an interview must still be readable
afterwards — because "nothing consumed stdin" is not observable from inside the
same process. Reintroducing the pre-#607 prompt turns both gates red.
